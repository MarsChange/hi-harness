// A driver spawned by the development Runtime otherwise inherits the terminal's
// privacy grants. Use the upstream launch path for every operation, including
// preflight and Live. Refuse to proceed if the OS still attributes us to a host.
fn own_identity() -> bool {
    unsafe extern "C" {
        fn responsibility_get_pid_responsible_for_pid(pid: libc::pid_t) -> libc::pid_t;
    }
    responsibility::reexec_disclaimed_if_needed(None);
    let pid = std::process::id() as libc::pid_t;
    unsafe { responsibility_get_pid_responsible_for_pid(pid) == pid }
}

// AXIsProcessTrusted can mean access to just one app on macOS 27.3.
// Resolve the SDK constants at runtime to keep the macOS 14 deployment target.
fn all_apps(prompt: bool) -> (bool, &'static str) {
    use core_foundation::{
        base::TCFType, boolean::CFBoolean, dictionary::CFDictionary,
        string::{CFString, CFStringRef},
    };
    use platform_macos::{ax::bindings::AXIsProcessTrustedWithOptions, permissions::status};

    fn constant(name: &std::ffi::CStr) -> Option<CFString> {
        // Each symbol is an exported CFStringRef variable owned by HIServices.
        unsafe {
            let ptr = libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()).cast::<CFStringRef>();
            let value = *ptr.as_ref()?;
            (!value.is_null()).then(|| CFString::wrap_under_get_rule(value))
        }
    }
    let target = constant(c"kAXTrustedCheckOptionTargetBundleIdentifier");
    let all = constant(c"kAXTrustedCheckTargetAllApplications");
    match (target, all) {
        (Some(key), Some(value)) => {
            let options = CFDictionary::from_CFType_pairs(&[
                (key, value.as_CFType()),
                (CFString::new("AXTrustedCheckOptionPrompt"), CFBoolean::from(prompt).as_CFType()),
            ]);
            let granted = unsafe { AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef()) };
            (granted, "all_apps")
        }
        (None, None) => {
            let granted = if prompt { status::request_accessibility() } else { status::accessibility_granted() };
            (granted, "legacy")
        }
        _ => (false, "unavailable"),
    }
}

// Hi-Skydive owns the process lifetime and presents the local consent UI.
// Enter the packed Live transport directly. Do not start the standalone CLI,
// its updater, an app daemon, or the legacy MCP socket proxy.
fn main() -> std::process::ExitCode {
    use platform_macos::permissions::status;
    use std::process::ExitCode;

    cua_driver_core::build_info::init(env!("CUA_DRIVER_GIT_SHA"));
    let args: Vec<_> = std::env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    if !own_identity() {
        return ExitCode::from(77);
    }
    match args.as_slice() {
        ["surface"] => {
            use platform_macos::ax::bindings::{ax_get_window_id, AXUIElementRef};
            unsafe extern "C" fn window_id(element: AXUIElementRef) -> u32 {
                // Swift borrows the live AX window for the duration of this call.
                unsafe { ax_get_window_id(element) }.unwrap_or_default()
            }
            unsafe extern "C" {
                fn hi_surface(window_id: unsafe extern "C" fn(AXUIElementRef) -> u32);
            }
            // The statically linked bridge runs on the main thread under this TCC identity.
            unsafe { hi_surface(window_id); }
            ExitCode::SUCCESS
        }
        ["mcp", "--direct"] => exit_code(live::main(live::Grant::default(), Vec::new())),
        // The host starts this short-lived actor only after local review. Binding
        // a PID removes apps, browser and registry forwarding from the transport.
        ["mcp", "--reviewed-pid", value] => {
            let Ok(pid) = value.parse::<u32>() else { return ExitCode::from(64) };
            if pid == 0 || pid > i32::MAX as u32 {
                return ExitCode::from(64);
            }
            let grant = live::Grant {
                pid: Some(pid),
                foreground: true,
                ..Default::default()
            };
            exit_code(live::main(grant, Vec::new()))
        }
        ["permissions", "status"] => {
            let (accessibility, scope) = all_apps(false);
            println!("{}", serde_json::json!({
                "driver": "hi-skydive",
                "version": env!("CARGO_PKG_VERSION"),
                "revision": env!("CUA_DRIVER_GIT_SHA"),
                "accessibility": accessibility,
                "accessibility_scope": scope,
                "screen_recording": status::screen_recording_granted(),
            }));
            ExitCode::SUCCESS
        }
        // A local confirmation covers only the named permission, even if
        // the user changes System Settings while the dialog is open.
        ["permissions", "request", "accessibility"] => {
            if !all_apps(false).0 {
                all_apps(true);
                // AX posts prompts asynchronously. Keep the responsible app
                // alive while macOS registers it in Privacy & Security.
                for _ in 0..10 {
                    std::thread::sleep(std::time::Duration::from_millis(200));
                    if all_apps(false).0 {
                        break;
                    }
                }
            }
            ExitCode::SUCCESS
        }
        ["permissions", "request", "screen"] => {
            if all_apps(false).0 && !status::screen_recording_granted() {
                status::request_screen_recording();
            }
            ExitCode::SUCCESS
        }
        _ => ExitCode::from(64),
    }
}
