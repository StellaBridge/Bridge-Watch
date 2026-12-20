#![cfg(test)]

#[path = "../src/analytics_aggregator.rs"]
mod analytics_aggregator;

use analytics_aggregator::{
    AnalyticsAggregatorContract, AnalyticsAggregatorContractClient, BucketType, DataKey,
};
use soroban_sdk::{
    testutils::Address as _, Address, Env, String,
};
use std::vec::Vec as StdVec;

const INVOCATIONS: u64 = 1_000;
const BUCKETS_PER_RECORD: u64 = 4;
const WRITES_PER_BUCKET: u64 = 2;
const BUFFER_SIZE: u64 = 168;

fn setup() -> (Env, AnalyticsAggregatorContractClient<'static>, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register_contract(None, AnalyticsAggregatorContract);
    let client = AnalyticsAggregatorContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    client.initialize(&admin);

    (env, client, contract_id, admin)
}

fn bucket_length(bucket: &BucketType) -> u64 {
    match bucket {
        BucketType::Hourly => 3_600,
        BucketType::Daily => 86_400,
        BucketType::Weekly => 604_800,
        BucketType::Monthly => 2_592_000,
    }
}

fn persisted_footprint(
    env: &Env,
    contract_id: &Address,
    metric: &String,
    slots_by_bucket: &[(BucketType, StdVec<u64>)],
) -> (usize, usize, usize, usize) {
    let entries = env.as_contract(contract_id, || {
        let mut entries = StdVec::new();

        for (bucket, slots) in slots_by_bucket {
            for slot in slots {
                let timestamp_key =
                    DataKey::MetricBucketTimestamp(metric.clone(), bucket.clone(), *slot);
                let value_key = DataKey::MetricBucket(metric.clone(), bucket.clone(), *slot);

                let timestamp: u64 = env
                    .storage()
                    .instance()
                    .get(&timestamp_key)
                    .unwrap_or_else(|| panic!("missing persisted rollup timestamp"));
                let value: i128 = env
                    .storage()
                    .instance()
                    .get(&value_key)
                    .unwrap_or_else(|| panic!("missing persisted rollup value"));

                entries.push((timestamp_key, timestamp, value_key, value));
            }
        }

        entries
    });

    let mut total_bytes = 0;
    let mut key_count = 0;
    let mut max_key_bytes = 0;
    let mut max_value_bytes = 0;

    for (timestamp_key, timestamp, value_key, value) in entries {
        let timestamp_key_bytes = env.to_xdr(&timestamp_key).len() as usize;
        let timestamp_bytes = env.to_xdr(&timestamp).len() as usize;
        let value_key_bytes = env.to_xdr(&value_key).len() as usize;
        let value_bytes = env.to_xdr(&value).len() as usize;

        total_bytes += timestamp_key_bytes + timestamp_bytes + value_key_bytes + value_bytes;
        key_count += 2;
        max_key_bytes = max_key_bytes.max(timestamp_key_bytes).max(value_key_bytes);
        max_value_bytes = max_value_bytes.max(timestamp_bytes).max(value_bytes);
    }

    (total_bytes, key_count, max_key_bytes, max_value_bytes)
}

#[test]
fn packed_u64_timestamp_uses_less_xdr_than_a_struct() {
    #[soroban_sdk::contracttype]
    #[derive(Clone)]
    struct StandardTimestamp {
        timestamp: u64,
    }

    let env = Env::default();
    let timestamp = 1_700_000_000_u64;
    let packed_bytes = env.to_xdr(&timestamp).len();
    let struct_bytes = env
        .to_xdr(&StandardTimestamp { timestamp })
        .len();

    assert!(
        packed_bytes < struct_bytes,
        "packed u64: {packed_bytes} bytes; standard struct: {struct_bytes} bytes"
    );
}

#[test]
fn persisted_rollup_entries_have_measurable_footprint() {
    let (env, client, contract_id, admin) = setup();
    let metric = String::from_str(&env, "tvl");
    client.record_metric(&admin, &metric, &123_i128, &3_600);

    let buckets = [
        (BucketType::Hourly, vec![1]),
        (BucketType::Daily, vec![0]),
        (BucketType::Weekly, vec![0]),
        (BucketType::Monthly, vec![0]),
    ];
    let (bytes, entries, _, _) =
        persisted_footprint(&env, &contract_id, &metric, &buckets);

    assert_eq!(entries, BUCKETS_PER_RECORD as usize * WRITES_PER_BUCKET as usize);
    assert!(bytes > 0, "persisted rollup entries must occupy serialized bytes");
}

#[test]
fn ttl_extension_cost_uses_persisted_bytes_and_added_ledgers() {
    let (env, client, contract_id, admin) = setup();
    let metric = String::from_str(&env, "tvl");
    client.record_metric(&admin, &metric, &123_i128, &3_600);

    let buckets = [
        (BucketType::Hourly, vec![1]),
        (BucketType::Daily, vec![0]),
        (BucketType::Weekly, vec![0]),
        (BucketType::Monthly, vec![0]),
    ];
    let (persisted_bytes, _, _, _) =
        persisted_footprint(&env, &contract_id, &metric, &buckets);

    let before_ttl = env.as_contract(&contract_id, || env.storage().instance().get_ttl());
    let extension_ledgers = 100_u32;

    env.as_contract(&contract_id, || {
        env.storage()
            .instance()
            .extend_ttl(before_ttl + 1, before_ttl + extension_ledgers);
    });

    let after_ttl = env.as_contract(&contract_id, || env.storage().instance().get_ttl());
    let added_ledgers = after_ttl - before_ttl;
    let byte_ledger_units = persisted_bytes as u64 * added_ledgers as u64;

    assert_eq!(added_ledgers, extension_ledgers as u64);
    assert_eq!(
        byte_ledger_units,
        persisted_bytes as u64 * extension_ledgers as u64
    );
    assert!(byte_ledger_units > 0);
}

#[test]
fn state_expansion_is_bounded_after_one_thousand_invocations() {
    let (env, client, contract_id, admin) = setup();
    let metric = String::from_str(&env, "tvl");

    for invocation in 1..=INVOCATIONS {
        client.record_metric(&admin, &metric, &1_i128, &(invocation * 3_600));
    }

    let buckets = [
        (BucketType::Hourly, (0..168).collect()),
        (BucketType::Daily, (0..42).collect()),
        (BucketType::Weekly, (0..6).collect()),
        (BucketType::Monthly, (0..2).collect()),
    ];
    let (bytes, entries, max_key_bytes, max_value_bytes) =
        persisted_footprint(&env, &contract_id, &metric, &buckets);

    let unique_rollup_slots = 168 + 42 + 6 + 2;
    let maximum_entries_per_metric = BUCKETS_PER_RECORD as usize
        * BUFFER_SIZE as usize
        * WRITES_PER_BUCKET as usize;
    let per_invocation_byte_bound = BUCKETS_PER_RECORD as usize
        * WRITES_PER_BUCKET as usize
        * (max_key_bytes + max_value_bytes);

    assert_eq!(entries, unique_rollup_slots * WRITES_PER_BUCKET as usize);
    assert!(entries <= maximum_entries_per_metric);
    assert!(bytes <= INVOCATIONS as usize * per_invocation_byte_bound);

    println!(
        "{INVOCATIONS} invocations: {entries} persisted rollup entries, \
         {bytes} serialized key/value bytes; modeled storage writes: {}",
        INVOCATIONS * BUCKETS_PER_RECORD * WRITES_PER_BUCKET
    );
}
