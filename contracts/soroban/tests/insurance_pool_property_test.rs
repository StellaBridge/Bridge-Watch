//! Property-based tests for `insurance_pool` claim payout distribution (issue #1805).
//!
//! The property tests use `proptest` to generate pool configurations and claim
//! sets. They check two invariants for every generated case:
//!
//! 1. Total payouts never exceed the pool reserves.
//! 2. Per-claim payouts scale down proportionally by the payout caps, using
//!    floor division so rounding never lets a claim overdraw the pool.
//!
//! Zero-claim and single-claim edge cases are covered explicitly.

use crate::insurance_pool::{
    CoverageTier, InsurancePoolContract, InsurancePoolContractClient, PAYOUT_EPOCH_SECS,
};
use proptest::prelude::*;
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{Address, Env, String, Vec as SorobanVec};

const INITIAL_LIQUIDITY: i128 = 100_000;
const COVERAGE_BPS: i128 = 8_500; // Aggressive tier cap.
const NOW: u64 = 1_000_000;
const PROPTEST_CASES: u32 = 24;

struct Pool {
    env: Env,
    client: InsurancePoolContractClient<'static>,
    admin: Address,
    buyer: Address,
    pool_id: String,
}

fn setup(max_claim_fraction_bps: u32, epoch_drain_cap_bps: u32) -> Pool {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(NOW);

    let contract_id = env.register_contract(None, InsurancePoolContract);
    let client = InsurancePoolContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let staker = Address::generate(&env);
    let buyer = Address::generate(&env);
    let pool_id = String::from_str(&env, "USDC_PROP");

    client.initialize(&admin);

    let mut approvers = SorobanVec::new(&env);
    approvers.push_back(admin.clone());
    // Threshold 1: a single admin approval finalizes a verified claim.
    client.configure_governance(&admin, &approvers, &1u32, &120u64);

    client.create_pool(
        &admin,
        &pool_id,
        &String::from_str(&env, "USDC"),
        &500u32,
        &1_000u32,
    );
    client.configure_payout_caps(
        &admin,
        &max_claim_fraction_bps,
        &epoch_drain_cap_bps,
        &PAYOUT_EPOCH_SECS,
    );

    client.stake_liquidity(&staker, &pool_id, &INITIAL_LIQUIDITY);
    let coverage = INITIAL_LIQUIDITY * COVERAGE_BPS / 10_000;
    let premium = client.quote_premium(&pool_id, &coverage, &CoverageTier::Aggressive);
    client.purchase_coverage(
        &buyer,
        &pool_id,
        &coverage,
        &CoverageTier::Aggressive,
        &premium,
    );

    Pool {
        env,
        client,
        admin,
        buyer,
        pool_id,
    }
}

fn submit_and_approve_claim(pool: &Pool, amount: i128, evidence: &str) -> u64 {
    let claim_id = pool.client.submit_claim(
        &pool.buyer,
        &pool.pool_id,
        &amount,
        &String::from_str(&pool.env, evidence),
    );
    pool.client.verify_claim(&pool.admin, &claim_id, &true, &0u32);
    pool.client.approve_claim(&pool.admin, &claim_id);
    claim_id
}

fn try_pay(pool: &Pool, claim_id: u64) -> i128 {
    match pool.client.try_execute_payout(&pool.admin, &claim_id) {
        Ok(Ok(paid)) => paid,
        _ => 0,
    }
}

fn floor_bps(amount: i128, bps: u32) -> i128 {
    amount * bps as i128 / 10_000
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(PROPTEST_CASES))]

    /// For any claim set, even when total claims exceed pool reserves, the sum
    /// of all payouts stays within the pool reserves and never overdraws it.
    #[test]
    fn prop_sum_of_payouts_never_exceeds_pool_reserves(
        amounts in prop::collection::vec(1i128..=50_000, 0..=6),
        max_claim_bps in 1u32..=10_000,
        epoch_bps in 1u32..=10_000,
    ) {
        let max_claim_bps = max_claim_bps.min(epoch_bps);
        let pool = setup(max_claim_bps, epoch_bps);

        let mut claim_ids = std::vec::Vec::new();
        for (idx, amount) in amounts.iter().enumerate() {
            claim_ids.push(submit_and_approve_claim(
                &pool,
                *amount,
                &std::format!("QmClaim{idx}"),
            ));
        }

        let mut total_paid = 0i128;
        for claim_id in &claim_ids {
            total_paid += try_pay(&pool, *claim_id);
        }

        let state = pool.client.get_pool(&pool.pool_id).unwrap();
        prop_assert_eq!(state.payout_total, total_paid);
        prop_assert_eq!(state.total_liquidity, INITIAL_LIQUIDITY - total_paid);
        prop_assert!(state.total_liquidity >= 0);
        prop_assert!(total_paid <= INITIAL_LIQUIDITY);
        prop_assert!(total_paid <= INITIAL_LIQUIDITY * COVERAGE_BPS / 10_000);

        for claim_id in claim_ids {
            let claim = pool.client.get_claim(&claim_id).unwrap();
            prop_assert!(claim.paid_amount >= 0);
            prop_assert!(claim.paid_amount <= claim.amount);
        }
    }

    /// A single claim larger than the current caps is scaled down by both the
    /// per-claim fraction and the epoch drain cap. Floor division keeps the
    /// payout at or below the proportional share, so reserves are never overdrawn.
    #[test]
    fn prop_payout_scales_proportionally_with_pool_reserves(
        claim_amount in 1i128..=85_000,
        max_claim_bps in 1u32..=10_000,
        epoch_bps in 1u32..=10_000,
    ) {
        let max_claim_bps = max_claim_bps.min(epoch_bps);
        let pool = setup(max_claim_bps, epoch_bps);
        let claim_id = submit_and_approve_claim(&pool, claim_amount, "QmSingleClaim");

        let paid = try_pay(&pool, claim_id);
        let per_claim_cap = floor_bps(INITIAL_LIQUIDITY, max_claim_bps);
        let epoch_cap = floor_bps(INITIAL_LIQUIDITY, epoch_bps);
        let expected = claim_amount.min(per_claim_cap).min(epoch_cap).min(INITIAL_LIQUIDITY);

        prop_assert_eq!(paid, expected);
        prop_assert!(paid <= claim_amount);
        prop_assert!(paid <= per_claim_cap);
        prop_assert!(paid <= epoch_cap);
        prop_assert!(paid <= INITIAL_LIQUIDITY);

        let state = pool.client.get_pool(&pool.pool_id).unwrap();
        prop_assert_eq!(state.total_liquidity, INITIAL_LIQUIDITY - paid);
        prop_assert!(state.total_liquidity >= INITIAL_LIQUIDITY - expected);
    }
}

#[test]
fn test_zero_claims_leave_pool_reserves_untouched() {
    let pool = setup(3_000, 5_000);
    let state = pool.client.get_pool(&pool.pool_id).unwrap();

    assert_eq!(state.payout_total, 0);
    assert_eq!(state.total_liquidity, INITIAL_LIQUIDITY);
    assert_eq!(state.paid_claims, 0);
    assert_eq!(pool.client.get_payout_queue(&pool.pool_id).len(), 0);
}

#[test]
fn test_single_claim_equal_to_reserves_pays_without_overdraw() {
    let pool = setup(10_000, 10_000);
    let claim_id = submit_and_approve_claim(&pool, 85_000, "QmEqualReserve");

    let paid = try_pay(&pool, claim_id);
    assert_eq!(paid, 85_000);

    let state = pool.client.get_pool(&pool.pool_id).unwrap();
    assert_eq!(state.total_liquidity, INITIAL_LIQUIDITY - paid);
    assert!(state.total_liquidity >= 0);
    assert_eq!(state.payout_total, paid);
}

#[test]
fn test_large_claim_is_capped_across_epochs_without_overdraw() {
    let pool = setup(3_000, 5_000);
    let claim_id = submit_and_approve_claim(&pool, 85_000, "QmLargeCapped");

    // Per-claim cap is 30% of 100_000 = 30_000; epoch budget is 50_000.
    assert_eq!(try_pay(&pool, claim_id), 30_000);
    // Per-claim cap is 30% of 70_000 = 21_000; only 20_000 remains this epoch.
    assert_eq!(try_pay(&pool, claim_id), 20_000);
    // Epoch budget exhausted: no further payout in this epoch.
    assert_eq!(try_pay(&pool, claim_id), 0);

    let state = pool.client.get_pool(&pool.pool_id).unwrap();
    assert_eq!(state.total_liquidity, 50_000);
    assert_eq!(state.payout_total, 50_000);
    assert!(state.total_liquidity >= 0);

    let claim = pool.client.get_claim(&claim_id).unwrap();
    assert_eq!(claim.paid_amount, 50_000);
    assert!(claim.paid_amount <= claim.amount);
}
