#![cfg(test)]

use bridge_watch_contracts::escrow_contract::{
    TimeLockedEscrowContract, TimeLockedEscrowContractClient,
};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    Address, Env, String, Vec,
};

const CPU_INSTRUCTION_BUDGET: u64 = 10_000_000;
const MEMORY_BYTES_BUDGET: u64 = 1_000_000;
const ESCROW_AMOUNT: i128 = 100_000;

type Fixture = (
    Env,
    TimeLockedEscrowContractClient<'static>,
    Address,
    Address,
    Address,
    Address,
);

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000_000);

    let contract_id = env.register(TimeLockedEscrowContract, ());
    let client = TimeLockedEscrowContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let fee_collector = Address::generate(&env);
    let depositor = Address::generate(&env);
    let recipient = Address::generate(&env);
    let mut approvers = Vec::new(&env);
    approvers.push_back(Address::generate(&env));

    client.initialize_escrow(&admin, &fee_collector, &100u32, &approvers, &1u32);

    let verifier = Address::generate(&env);
    (env, client, admin, depositor, recipient, verifier)
}

fn create_escrow(
    env: &Env,
    client: &TimeLockedEscrowContractClient,
    depositor: &Address,
    recipient: &Address,
    verifier: &Address,
) -> u64 {
    client.create_escrow(
        depositor,
        recipient,
        &String::from_str(env, "benchmark-bridge"),
        &String::from_str(env, "USDC"),
        &ESCROW_AMOUNT,
        &String::from_str(env, "benchmark-deposit"),
        verifier,
        &String::from_str(env, "benchmark-proof"),
    )
}

fn measure_operation(env: &Env, operation_name: &str, operation: impl FnOnce()) {
    let mut budget = env.cost_estimate().budget();
    budget.reset_limits(CPU_INSTRUCTION_BUDGET, MEMORY_BYTES_BUDGET);
    budget.reset_tracker();

    operation();

    let cpu_instructions = budget.cpu_instruction_cost();
    let memory_bytes = budget.memory_bytes_cost();
    println!("{operation_name}: {cpu_instructions} CPU instructions, {memory_bytes} memory bytes");

    assert!(
        cpu_instructions > 0,
        "{operation_name} must consume CPU instructions"
    );
    assert!(
        cpu_instructions < CPU_INSTRUCTION_BUDGET,
        "{operation_name} exceeded the CPU instruction budget"
    );
    assert!(memory_bytes > 0, "{operation_name} must consume memory");
    assert!(
        memory_bytes < MEMORY_BYTES_BUDGET,
        "{operation_name} exceeded the memory budget"
    );
}

#[test]
fn deposit_stays_within_cpu_and_memory_budgets() {
    let (env, client, _admin, depositor, recipient, verifier) = setup();

    measure_operation(&env, "deposit", || {
        create_escrow(&env, &client, &depositor, &recipient, &verifier);
    });
}

#[test]
fn release_stays_within_cpu_and_memory_budgets() {
    let (env, client, _admin, depositor, recipient, verifier) = setup();
    let escrow_id = create_escrow(&env, &client, &depositor, &recipient, &verifier);
    client.sync_verification(&verifier, &escrow_id, &true);
    env.ledger().set_timestamp(1_004_000);

    measure_operation(&env, "release", || {
        assert_eq!(
            client.release_escrow(&recipient, &escrow_id, &50_000),
            50_000
        );
    });
}

#[test]
fn refund_stays_within_cpu_and_memory_budgets() {
    let (env, client, _admin, depositor, recipient, verifier) = setup();
    let escrow_id = create_escrow(&env, &client, &depositor, &recipient, &verifier);

    measure_operation(&env, "refund", || {
        assert_eq!(client.refund_escrow(&depositor, &escrow_id), 99_000);
    });
}
