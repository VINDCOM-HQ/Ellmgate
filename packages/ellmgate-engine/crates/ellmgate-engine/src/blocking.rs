pub(crate) fn spawn_blocking<F, T>(work: F) -> tokio::task::JoinHandle<T>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    #[cfg(test)]
    let work =
        crate::config::developer_override_scope::carried(crate::enrollment::console::carried(
            crate::enrollment::device_cert::carried(crate::enrollment::managed_user_key::carried(
                crate::tools::trusted_program::carried(work),
            )),
        ));
    tokio::task::spawn_blocking(work)
}

#[cfg(test)]
#[path = "blocking_tests.rs"]
mod tests;
