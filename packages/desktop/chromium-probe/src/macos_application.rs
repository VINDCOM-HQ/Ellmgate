use cef::application_mac::{CefAppProtocol, CrAppControlProtocol, CrAppProtocol};
use objc2::{
    DefinedClass, MainThreadMarker, define_class, extern_methods, msg_send, rc::Retained,
    runtime::Bool,
};
use objc2_app_kit::{NSApplication, NSEvent};
use std::cell::Cell;

define_class!(
    #[unsafe(super(NSApplication))]
    #[ivars = Cell<Bool>]
    struct EllmgateBrowserApplication;

    impl EllmgateBrowserApplication {
        #[unsafe(method(sendEvent:))]
        unsafe fn dispatch_event(&self, event: &NSEvent) {
            let previous = self.ivars().replace(Bool::YES);
            let _: () = unsafe { msg_send![super(self), sendEvent: event] };
            self.ivars().set(previous);
        }
    }

    unsafe impl CrAppProtocol for EllmgateBrowserApplication {
        #[unsafe(method(isHandlingSendEvent))]
        unsafe fn is_handling_send_event(&self) -> Bool {
            self.ivars().get()
        }
    }

    unsafe impl CrAppControlProtocol for EllmgateBrowserApplication {
        #[unsafe(method(setHandlingSendEvent:))]
        unsafe fn set_handling_send_event(&self, handling: Bool) {
            self.ivars().set(handling);
        }
    }

    unsafe impl CefAppProtocol for EllmgateBrowserApplication {}
);

impl EllmgateBrowserApplication {
    extern_methods!(
        #[unsafe(method(sharedApplication))]
        fn shared_application(main_thread: MainThreadMarker) -> Retained<NSApplication>;
    );
}

pub(super) fn initialize() -> Result<(), &'static str> {
    let main_thread = MainThreadMarker::new().ok_or("Chromium needs the AppKit main thread")?;
    EllmgateBrowserApplication::shared_application(main_thread)
        .downcast::<EllmgateBrowserApplication>()
        .map(|_| ())
        .map_err(|_| "AppKit initialized before the Chromium application")
}
