pub(crate) const CHAT_ROUTE_SOURCE: &str = concat!(
    include_str!("mod.rs"),
    include_str!("attachments.rs"),
    include_str!("pre_dispatch_gates.rs"),
    include_str!("task_tool_args.rs"),
    include_str!("turn_gates.rs"),
);
