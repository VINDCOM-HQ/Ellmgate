use std::sync::Arc;

use ellmgate_tui_core::enterprise::NoOpEnterpriseAuth;

fn main() {
    ellmgate_tui::run(Arc::new(NoOpEnterpriseAuth));
}
