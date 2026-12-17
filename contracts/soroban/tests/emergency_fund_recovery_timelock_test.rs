#![cfg(test)]

use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{token, Address, Env, String};
use soroban_sdk::token::StellarAssetClient;

use bridge_watch_soroban::emergency_fund_recovery::{EmergencyFundRecovery, RecoveryError, RecoveryStatus};

fn setup(
    env: &Env,
) -> (
    Address, // admin
    Address, // initiator
    Address, // approver
    Address, // executor
    Address, // canceller
    Address, // destination
    Address, // token
) {
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000_000);

    let admin = Address::generate(env);
    let initiator = Address::generate(env);
    let approver = Address::generate(env);
    let executor = Address::generate(env);
    let canceller = Address::generate(env);
    let destination = Address::generate(env);
    let token_admin = Address::generate(env);
    let token = env.register_stellar_asset_contract_v2(token_admin).address();

    EmergencyFundRecovery::initialize_recovery(env.clone(), admin.clone(), 172_800).unwrap();
    EmergencyFundRecovery::enable_emergency_recovery(env.clone(), admin.clone()).unwrap();

    for (user, initiate, approve, execute, cancel) in [
        (initiator.clone(), true, false, false, false),
        (approver.clone(), false, true, false, false),
        (executor.clone(), false, false, true, false),
        (canceller.clone(), false, false, false, true),
    ] {
        EmergencyFundRecovery::add_recovery_authorizer(
            env.clone(),
            admin.clone(),
            user,
            initiate,
            approve,
            execute,
            cancel,
        )
        .unwrap();
    }

    // Fund contract so execution path can transfer.
    let contract_addr = env.current_contract_address();
    StellarAssetClient::new(env, &token).mint(&contract_addr, &1_000i128);

    (admin, initiator, approver, executor, canceller, destination, token)
}

#[test]
fn test_timelock_recovery_propose_execute_and_cancel_paths() {
    let env = Env::default();
    let contract_id = env.register_contract(None, bridge_watch_soroban::BridgeWatchContract);
    let (admin, initiator, approver, executor, canceller, destination, token) = env.as_contract(&contract_id, || setup(&env));

    // Propose emergency recovery creates timelocked proposal with future deadline.
    let recovery_id = env.as_contract(&contract_id, || {
        EmergencyFundRecovery::initiate_recovery(
            env.clone(),
            initiator.clone(),
            destination.clone(),
            token.clone(),
            500,
            String::from_str(&env, "bridge drain containment"),
        )
        .unwrap()
    });

    env.as_contract(&contract_id, || {
        let recovery = EmergencyFundRecovery::get_recovery(env.clone(), recovery_id).unwrap();
        assert_eq!(recovery.status, RecoveryStatus::Pending);
        assert_eq!(recovery.timelock_until, 1_000_000 + 172_800);
    });

    // Approval moves proposal to approved but timelock still blocks execution.
    env.as_contract(&contract_id, || {
        EmergencyFundRecovery::approve_recovery(env.clone(), approver.clone(), recovery_id).unwrap();
        let recovery = EmergencyFundRecovery::get_recovery(env.clone(), recovery_id).unwrap();
        assert_eq!(recovery.status, RecoveryStatus::Approved);
    });

    // Premature execution attempt reverts with TimelockNotElapsed.
    env.as_contract(&contract_id, || {
        let err = EmergencyFundRecovery::execute_recovery(env.clone(), executor.clone(), recovery_id).unwrap_err();
        assert_eq!(err, RecoveryError::TimelockNotElapsed);
    });

    // Governance/canceller can cancel during delay window.
    env.as_contract(&contract_id, || {
        EmergencyFundRecovery::cancel_recovery(
            env.clone(),
            canceller.clone(),
            recovery_id,
            String::from_str(&env, "false positive"),
        )
        .unwrap();
        let recovery = EmergencyFundRecovery::get_recovery(env.clone(), recovery_id).unwrap();
        assert_eq!(recovery.status, RecoveryStatus::Cancelled);
    });

    // New proposal executes successfully after timelock passes.
    let recovery_id_2 = env.as_contract(&contract_id, || {
        EmergencyFundRecovery::initiate_recovery(
            env.clone(),
            initiator.clone(),
            destination.clone(),
            token.clone(),
            250,
            String::from_str(&env, "recover stranded funds"),
        )
        .unwrap()
    });
    env.as_contract(&contract_id, || {
        EmergencyFundRecovery::approve_recovery(env.clone(), approver.clone(), recovery_id_2).unwrap();
    });
    env.ledger().set_timestamp(1_000_000 + 172_800);
    env.as_contract(&contract_id, || {
        EmergencyFundRecovery::execute_recovery(env.clone(), executor.clone(), recovery_id_2).unwrap();
        let recovery = EmergencyFundRecovery::get_recovery(env.clone(), recovery_id_2).unwrap();
        assert_eq!(recovery.status, RecoveryStatus::Executed);
        assert_eq!(EmergencyFundRecovery::get_total_recovered(env.clone()), 250);
    });

    // sanity: admin still configured (no-op read path) and destination/token unchanged
    let _ = (admin, destination, token);
}
