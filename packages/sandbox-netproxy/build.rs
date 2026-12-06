use ellmgate_windows_resource::Binary;

fn main() -> Result<(), String> {
    println!("cargo::rerun-if-changed=build.rs");
    ellmgate_windows_resource::embed(
        "ellmgate-netproxy",
        &Binary {
            shipped_name: "ellmgate-netproxy",
            file_description: "Ellmgate network proxy",
        },
    )
}
