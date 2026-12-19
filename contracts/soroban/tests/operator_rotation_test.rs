#![cfg(test)]

use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{symbol_short, Address, Env, IntoVal, String};

use bridge_watch_soroban::BridgeWatchContract;
use bridge_watch_soroban::operator_rotation::{self, OperatorRotationKey};

fn setup() -> (Env, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000_000);

    let contract_id = env.register_contract(None, BridgeWatchContract);
    let admin = Address::generate(&env);
    env.as_contract(&contract_id, || {
        env.storage()
            .instance()
            .set(&bridge_watch_soroban::keys::ADMIN, &admin);
    });

    (env, contract_id, admin)
}

#[test]
fn test_operator_rotation_handoff_grace_and_revocation() {
    let (env, contract_id, admin) = setup();
    let old_op = Address::generate(&env);
    let new_op = Address::generate(&env);

    // Multi-sig/admin proposal outcome applied: initiate rotation by adding both operators.
    env.as_contract(&contract_id, || {
        operator_rotation::add_operator(&env, &admin, &old_op, String::from_str(&env, "old-relayer"));
        operator_rotation::add_operator(&env, &admin, &new_op, String::from_str(&env, "new-relayer"));
    });

    // Grace window / transition period: both keys are active and can attest.
    env.as_contract(&contract_id, || {
        assert!(operator_rotation::is_operator(&env, &old_op));
        assert!(operator_rotation::is_operator(&env, &new_op));
        let active = operator_rotation::get_active_operators(&env);
        assert_eq!(active.len(), 2);
    });

    // Complete revocation of retired key after grace period.
    env.ledger().set_timestamp(1_000_000 + 86_400);
    env.as_contract(&contract_id, || {
        operator_rotation::remove_operator(&env, &admin, &old_op);
        assert!(!operator_rotation::is_operator(&env, &old_op));
        assert!(operator_rotation::is_operator(&env, &new_op));

        // Attestations from retired keys are rejected by operator check.
        let retired = operator_rotation::get_operator(&env, &old_op).expect("operator record");
        assert!(!retired.is_active);

        // Sanity: storage key still exists for audit/history but is inactive.
        let key = OperatorRotationKey::Operator(old_op.clone());
        let stored = env
            .storage()
            .persistent()
            .get::<_, bridge_watch_soroban::operator_rotation::Operator>(&key)
            .expect("stored operator");
        assert_eq!(stored.address, old_op);
        assert_eq!(stored.removed_by.unwrap(), admin);

        // Event/API smoke: active list contains only incoming operator.
        let active = operator_rotation::get_active_operators(&env);
        assert_eq!(active.len(), 1);
        assert_eq!(active.get(0).unwrap().address, new_op);
        let _ = symbol_short!("op_add").into_val(&env); // keeps symbol usage explicit in test context
    });
}
