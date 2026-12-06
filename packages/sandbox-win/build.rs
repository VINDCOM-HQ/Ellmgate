use ellmgate_windows_resource::Binary;

fn main() -> Result<(), String> {
    println!("cargo::rerun-if-changed=build.rs");
    ellmgate_windows_resource::embed(
        "ellmgate-sandbox",
        &Binary {
            shipped_name: "ellmgate-sandbox",
            file_description: "Ellmgate Windows sandbox",
        },
    )
}
