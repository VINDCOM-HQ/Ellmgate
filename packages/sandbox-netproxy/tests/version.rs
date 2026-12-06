use std::process::Command;

#[test]
fn the_proxy_reports_the_product_version() {
    let output = Command::new(env!("CARGO_BIN_EXE_ellmgate-netproxy"))
        .arg("--version")
        .output()
        .expect("run the proxy");
    assert!(output.status.success());
    let reported = String::from_utf8_lossy(&output.stdout);
    assert_eq!(
        reported.split_whitespace().last(),
        Some(ellmgate_product_version::PRODUCT_VERSION)
    );
}
