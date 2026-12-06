#[cfg(all(feature = "testing", not(debug_assertions), not(test)))]
compile_error!(
    "the testing feature enables test-only trust and storage overrides and must never be built into a release binary"
);

fn main() -> anyhow::Result<()> {
    ellmgate_gateway::server::run(ellmgate_gateway::extensions::community())
}
