#[cfg(windows)]
mod snap_target;

#[cfg(windows)]
pub(crate) use snap_target::SnapTargetSlot;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_specta::Event;

use crate::ipc_error::{IpcError, IpcErrorCode};

const MAX_COORDINATE: i32 = 32_768;
const MAX_EXTENT: i32 = 1_024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SnapTargetBounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SnapTargetPointer {
    Enter,
    Leave,
    Press,
    Release,
}

#[derive(Clone, Debug, Serialize, specta::Type, Event)]
pub struct SnapTargetChanged {
    pub pointer: SnapTargetPointer,
}

pub(crate) fn checked_bounds(bounds: SnapTargetBounds) -> Option<SnapTargetBounds> {
    let placed =
        (0..=MAX_COORDINATE).contains(&bounds.x) && (0..=MAX_COORDINATE).contains(&bounds.y);
    let sized =
        (1..=MAX_EXTENT).contains(&bounds.width) && (1..=MAX_EXTENT).contains(&bounds.height);
    (placed && sized).then_some(bounds)
}

#[tauri::command]
#[specta::specta]
pub fn place_snap_target(app: AppHandle, bounds: Option<SnapTargetBounds>) -> Result<(), IpcError> {
    let checked = match bounds {
        Some(requested) => {
            Some(checked_bounds(requested).ok_or(IpcError::new(IpcErrorCode::InvalidRequest))?)
        }
        None => None,
    };
    place(&app, checked)
}

#[cfg(windows)]
fn place(app: &AppHandle, bounds: Option<SnapTargetBounds>) -> Result<(), IpcError> {
    snap_target::place(app, bounds)
}

#[cfg(windows)]
pub(crate) fn hide_snap_target<R: tauri::Runtime>(app: &AppHandle<R>) {
    snap_target::hide(app);
}

#[cfg(not(windows))]
fn place(_app: &AppHandle, _bounds: Option<SnapTargetBounds>) -> Result<(), IpcError> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds(x: i32, y: i32, width: i32, height: i32) -> SnapTargetBounds {
        SnapTargetBounds {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn a_button_sized_target_inside_the_window_is_accepted() {
        let target = bounds(1180, 0, 46, 44);
        assert_eq!(checked_bounds(target), Some(target));
    }

    #[test]
    fn empty_negative_or_oversized_targets_are_refused() {
        assert_eq!(checked_bounds(bounds(10, 10, 0, 44)), None);
        assert_eq!(checked_bounds(bounds(10, 10, 46, 0)), None);
        assert_eq!(checked_bounds(bounds(-1, 0, 46, 44)), None);
        assert_eq!(checked_bounds(bounds(0, -1, 46, 44)), None);
        assert_eq!(checked_bounds(bounds(0, 0, MAX_EXTENT + 1, 44)), None);
        assert_eq!(checked_bounds(bounds(MAX_COORDINATE + 1, 0, 46, 44)), None);
    }

    #[test]
    fn the_bounds_reject_fields_the_page_should_not_send() {
        let extra = serde_json::json!({ "x": 0, "y": 0, "width": 46, "height": 44, "parent": 1 });
        assert!(serde_json::from_value::<SnapTargetBounds>(extra).is_err());
    }

    #[test]
    fn pointer_changes_reach_the_page_in_snake_case() {
        let changed = SnapTargetChanged {
            pointer: SnapTargetPointer::Release,
        };
        assert_eq!(
            serde_json::to_value(changed).ok(),
            Some(serde_json::json!({ "pointer": "release" }))
        );
    }
}
