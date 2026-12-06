#[tokio::test]
async fn blocking_work_sees_the_managed_directory_of_the_task_that_started_it() {
    let dir = std::env::temp_dir().join("ellmgate-blocking-scope-probe");
    let _scope = crate::enrollment::console::ManagedDirScope::enter(&dir);
    let seen = super::spawn_blocking(crate::enrollment::console::managed_dir)
        .await
        .expect("blocking work");
    assert_eq!(seen.as_deref(), Some(dir.as_path()));
}

#[tokio::test]
async fn blocking_work_started_without_a_scope_sees_none_of_another_tests_directory() {
    let seen = super::spawn_blocking(crate::enrollment::console::managed_dir)
        .await
        .expect("blocking work");
    let other = std::env::temp_dir().join("ellmgate-blocking-scope-probe");
    assert_ne!(seen.as_deref(), Some(other.as_path()));
}
