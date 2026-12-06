use ellmgate_windows_resource::Binary;

fn main() -> Result<(), String> {
    ellmgate_windows_resource::embed(
        "ellmgate-tui",
        &Binary {
            shipped_name: "ellmgate-tui",
            file_description: "Ellmgate terminal client",
        },
    )
}
