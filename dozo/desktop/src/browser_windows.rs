//! The bot's own browser, the part only Windows has (`browser.rs` calls it): where a browser is
//! looked for, who can open its profile folder, and its start.
//!
//! The browser gets its DevTools pipe as the C runtime hands files to a program it starts: fds 3
//! and 4 in the start information. Those two handles are all it inherits, and it is in a job of
//! its own (`stack_os::windows::Job`) from its first instruction, so the job ends whatever it
//! starts, and the system ends the job with the app however the app ends.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString, c_void};
use std::io;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use windows_sys::Win32::Foundation::{
    CloseHandle, HANDLE, HANDLE_FLAG_INHERIT, HWND, INVALID_HANDLE_VALUE, LPARAM, LocalFree,
    SetHandleInformation, WAIT_TIMEOUT,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSecurityDescriptorToStringSecurityDescriptorW, ConvertSidToStringSidW,
    ConvertStringSecurityDescriptorToSecurityDescriptorW, GetNamedSecurityInfoW, SDDL_REVISION_1,
    SE_FILE_OBJECT, SetNamedSecurityInfoW,
};
use windows_sys::Win32::Security::{
    ACL, DACL_SECURITY_INFORMATION, GetSecurityDescriptorDacl, GetTokenInformation,
    PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::Threading::{
    CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList,
    EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcess, InitializeProcThreadAttributeList,
    OpenProcess, OpenProcessToken, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
    PROC_THREAD_ATTRIBUTE_JOB_LIST, PROCESS_INFORMATION, PROCESS_SYNCHRONIZE, STARTF_USESTDHANDLES,
    STARTUPINFOEXW, UpdateProcThreadAttribute, WaitForSingleObject,
};
use windows_sys::Win32::UI::Shell::{
    FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86, SHGetKnownFolderPath,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowThreadProcessId, HWND_BOTTOM, IsIconic, SW_SHOWNOACTIVATE,
    SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos, ShowWindowAsync,
};
use windows_sys::core::{BOOL, GUID};

use super::Pipe;
use crate::stack_os::windows::{Job, starting};

/// Where each browser's installer puts it, in the order they are taken. Edge comes last: every
/// Windows has it, so a browser the person installed goes before it.
const BROWSERS: &[&str] = &[
    r"Google\Chrome\Application\chrome.exe",
    r"BraveSoftware\Brave-Browser\Application\brave.exe",
    r"Microsoft\Edge\Application\msedge.exe",
];

/// The browsers installed for everyone on this computer. The Program Files folders are asked of
/// the system, not read from variables, which any program running as this user can set for the
/// app; a browser installed for one user alone lives in a folder that user's programs can write,
/// and is passed over, as is one a link leads out of Program Files.
pub fn installed() -> impl Iterator<Item = PathBuf> {
    let folders: Vec<PathBuf> = [&FOLDERID_ProgramFiles, &FOLDERID_ProgramFilesX86]
        .into_iter()
        .filter_map(known_folder)
        .collect();
    BROWSERS.iter().filter_map(move |browser| {
        folders
            .iter()
            .find_map(|folder| installed_in(folder, browser))
    })
}

fn installed_in(folder: &Path, browser: &str) -> Option<PathBuf> {
    let program = folder.join(browser);
    let real = std::fs::canonicalize(&program).ok()?;
    let inside = real.starts_with(std::fs::canonicalize(folder).ok()?);
    (inside && real.is_file()).then_some(program)
}

fn known_folder(id: &GUID) -> Option<PathBuf> {
    let mut path = std::ptr::null_mut();
    // SAFETY: the system fills in a string that ends with a NUL, freed here as it asks, also
    // when it found none.
    unsafe {
        let found = SHGetKnownFolderPath(id, 0, std::ptr::null_mut(), &mut path) == 0;
        let folder = found.then(|| PathBuf::from(string(path)));
        CoTaskMemFree(path.cast());
        folder
    }
}

/// # Safety
/// `text` points at a string that ends with a NUL.
unsafe fn string(text: *const u16) -> OsString {
    // SAFETY: read up to the NUL the caller promises.
    unsafe {
        let length = (0..).take_while(|at| *text.add(*at) != 0).count();
        OsString::from_wide(std::slice::from_raw_parts(text, length))
    }
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

/// What the browser is also told here. `msSsoByHttpDefer` off: Edge otherwise signs every
/// profile, a bot's included, in to Microsoft's sites with the account this Windows is signed in
/// with. `msForceBrowserSignIn` off: nothing asks the person to sign the bot's browser in.
/// `CalculateNativeWinOcclusion` off: the browser draws on behind the person's own windows, as a
/// page that was never drawn takes no click. This computer's user name and password go to no site
/// by themselves (the one host named does not exist). No site opens in Internet Explorer mode,
/// whose engine goes around the proxy, not even one a policy lists for it: the DevTools pipe alone
/// keeps Edge from it too (measured), but nothing promises that. The last two keep the started
/// process the browser: it would otherwise start itself again, outside the job or without the
/// pipe, when this app runs as administrator or Windows runs the browser in a compatibility mode.
pub const ARGUMENTS: &[&str] = &[
    "--disable-features=msSsoByHttpDefer,msForceBrowserSignIn,CalculateNativeWinOcclusion",
    "--auth-server-allowlist=none.invalid",
    "--internet-explorer-integration=none",
    "--do-not-de-elevate",
    "--edge-skip-compat-layer-relaunch",
];

/// A security descriptor the system allocated.
struct Descriptor(PSECURITY_DESCRIPTOR);

impl Drop for Descriptor {
    fn drop(&mut self) {
        // SAFETY: allocated by the system for the caller to free, once.
        unsafe { LocalFree(self.0) };
    }
}

impl Descriptor {
    fn parse(text: &str) -> io::Result<Self> {
        let mut descriptor = std::ptr::null_mut();
        // SAFETY: the text ends with a NUL; the system allocates the answer.
        let made = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide(OsStr::new(text)).as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                std::ptr::null_mut(),
            )
        };
        if made == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(descriptor))
    }

    fn of(path: &[u16]) -> io::Result<Self> {
        let mut descriptor = std::ptr::null_mut();
        // SAFETY: the path ends with a NUL; the system allocates the answer.
        let error = unsafe {
            GetNamedSecurityInfoW(
                path.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut descriptor,
            )
        };
        if error != 0 {
            return Err(io::Error::from_raw_os_error(error as i32));
        }
        Ok(Self(descriptor))
    }

    /// Whether it takes nothing from the folder above, and the entries that say who may do what.
    fn access(&self) -> io::Result<(bool, String)> {
        let mut text = std::ptr::null_mut();
        // SAFETY: a whole descriptor; the system allocates a string that ends with a NUL, freed
        // once read.
        let text = unsafe {
            let written = ConvertSecurityDescriptorToStringSecurityDescriptorW(
                self.0,
                SDDL_REVISION_1,
                DACL_SECURITY_INFORMATION,
                &mut text,
                std::ptr::null_mut(),
            );
            if written == 0 {
                return Err(io::Error::last_os_error());
            }
            let owned = string(text).to_string_lossy().into_owned();
            LocalFree(text.cast());
            owned
        };
        // `D:` and its flags, then the entries, each in parentheses.
        let (flags, entries) = text.split_at(text.find('(').unwrap_or(text.len()));
        let flags = flags.strip_prefix("D:").unwrap_or_default();
        Ok((flags.contains('P'), entries.to_owned()))
    }
}

/// A folder only this user can open: not other users, not administrators, and nothing taken from
/// the folder above. Fails where the disk keeps no permissions.
pub fn private_folder(path: &Path) -> io::Result<()> {
    std::fs::create_dir_all(path)?;
    let path = wide(path.as_os_str());
    let wanted = Descriptor::parse(&format!("D:P(A;OICI;FA;;;{})", this_user()?))?;
    let access = wanted.access()?;
    // Setting it goes through every file inside: only when it is not so already.
    if Descriptor::of(&path)?.access()? == access {
        return Ok(());
    }
    let (mut present, mut defaulted) = (0, 0);
    let mut list: *mut ACL = std::ptr::null_mut();
    // SAFETY: the list points into `wanted`, which outlives both calls; the path ends with a NUL.
    let error = unsafe {
        if GetSecurityDescriptorDacl(wanted.0, &mut present, &mut list, &mut defaulted) == 0 {
            return Err(io::Error::last_os_error());
        }
        SetNamedSecurityInfoW(
            path.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            list,
            std::ptr::null(),
        )
    };
    if error != 0 {
        return Err(io::Error::from_raw_os_error(error as i32));
    }
    if Descriptor::of(&path)?.access()? == access {
        Ok(())
    } else {
        Err(io::ErrorKind::Unsupported.into())
    }
}

/// The security identifier of the user this app runs as.
fn this_user() -> io::Result<String> {
    // Room for the structure and the longest identifier (68 bytes), aligned for both.
    let mut user = [0u64; 16];
    let mut length = 0;
    let mut text = std::ptr::null_mut();
    // SAFETY: this process's own token, closed after use; the answer fits the buffer whose size
    // is given and holds the identifier it points at; the string is freed once read.
    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(io::Error::last_os_error());
        }
        let read = GetTokenInformation(
            token,
            TokenUser,
            user.as_mut_ptr().cast::<c_void>(),
            size_of_val(&user) as u32,
            &mut length,
        );
        let error = io::Error::last_os_error();
        CloseHandle(token);
        if read == 0 {
            return Err(error);
        }
        let user = &*user.as_ptr().cast::<TOKEN_USER>();
        if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 {
            return Err(io::Error::last_os_error());
        }
        let owned = string(text).to_string_lossy().into_owned();
        LocalFree(text.cast());
        Ok(owned)
    }
}

/// The variables a browser needs, in capitals: names are compared without case here.
const ENV: &[&str] = &[
    "ALLUSERSPROFILE",
    "APPDATA",
    "COMMONPROGRAMFILES",
    "COMMONPROGRAMFILES(X86)",
    "COMMONPROGRAMW6432",
    "COMPUTERNAME",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "NUMBER_OF_PROCESSORS",
    "OS",
    "PATH",
    "PROCESSOR_ARCHITECTURE",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "PUBLIC",
    "SESSIONNAME",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "USERDOMAIN",
    "USERNAME",
    "USERPROFILE",
    "WINDIR",
];

/// The environment block of `ENV` alone, in the order the system wants: no variable of this
/// app's, such as SSLKEYLOGFILE or CHROME_LOG_FILE, makes the browser write what it does.
fn environment(vars: impl Iterator<Item = (OsString, OsString)>) -> Vec<u16> {
    let passed: BTreeMap<String, OsString> = vars
        .map(|(name, value)| (name.to_string_lossy().to_ascii_uppercase(), value))
        .filter(|(name, _)| ENV.contains(&name.as_str()))
        .collect();
    let mut block = Vec::new();
    for (name, value) in passed {
        block.extend(name.encode_utf16());
        block.push(u16::from(b'='));
        block.extend(value.encode_wide());
        block.push(0);
    }
    block.push(0);
    block
}

/// A command line a program splits back into exactly these arguments.
fn command_line(program: &Path, args: &[String]) -> Vec<u16> {
    let mut line: Vec<u16> = Vec::new();
    let program = program.to_string_lossy().into_owned();
    for arg in std::iter::once(&program).chain(args) {
        if !line.is_empty() {
            line.push(u16::from(b' '));
        }
        // In quotes, with each quote escaped and the backslashes before one doubled.
        let mut quoted = String::from("\"");
        let mut slashes = 0;
        for c in arg.chars() {
            if c == '"' {
                quoted.push_str(&"\\".repeat(slashes + 1));
            }
            slashes = if c == '\\' { slashes + 1 } else { 0 };
            quoted.push(c);
        }
        quoted.push_str(&"\\".repeat(slashes));
        quoted.push('"');
        line.extend(quoted.encode_utf16());
    }
    line.push(0);
    line
}

/// The C runtime's list of open files for a new process: fds 0 to 2 closed, then `files` as 3
/// and on, each an open pipe. A count, a byte of flags each, then the handles.
fn runtime_files(files: &[HANDLE]) -> Vec<u8> {
    const OPEN_PIPE: u8 = 0x01 | 0x08;
    let count = 3 + files.len();
    let mut list = (count as u32).to_le_bytes().to_vec();
    list.extend([0; 3]);
    list.extend(files.iter().map(|_| OPEN_PIPE));
    for handle in [INVALID_HANDLE_VALUE; 3].iter().chain(files) {
        list.extend((*handle as usize).to_ne_bytes());
    }
    list
}

/// A running browser with everything it started.
pub struct Child {
    pid: u32,
    process: OwnedHandle,
    job: Job,
}

/// Every process `kill` ended that may not be wholly gone. A job counts one as gone while the
/// system still closes its files: a browser started then finds its profile in use and ends.
static ENDING: Mutex<Vec<OwnedHandle>> = Mutex::new(Vec::new());

/// Returns once everything `kill` ended is wholly gone.
async fn gone() {
    loop {
        {
            let mut ending = ENDING.lock().unwrap();
            // SAFETY: a plain call on a handle of ours, which does not wait.
            ending.retain(|process| unsafe {
                WaitForSingleObject(process.as_raw_handle(), 0) == WAIT_TIMEOUT
            });
            if ending.is_empty() {
                return;
            }
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

impl Child {
    #[cfg(test)]
    pub fn id(&self) -> Option<u32> {
        Some(self.pid)
    }

    /// Returns once the browser and everything it started have ended.
    pub async fn wait(&mut self) -> io::Result<()> {
        while self.job.active() > 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        gone().await;
        Ok(())
    }

    /// Everything the browser started, itself included.
    #[cfg(test)]
    pub fn processes(&self) -> Vec<u32> {
        self.job.processes()
    }
}

/// Ends the browser and everything it started.
pub fn kill(child: &mut Child) {
    let started = child.job.processes().into_iter().filter_map(|pid| {
        // SAFETY: a plain call; a handle it gives is ours, closed once. One that has ended gives
        // none.
        unsafe {
            let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            (!process.is_null()).then(|| OwnedHandle::from_raw_handle(process))
        }
    });
    let all = started.chain(child.process.try_clone());
    ENDING.lock().unwrap().extend(all);
    child.job.end();
}

/// Puts back each window of the browser's that is minimized, behind all others and without taking
/// the keyboard: a minimized window draws nothing, so no picture of its page comes and a page it
/// opens takes no click.
pub fn unminimize(child: &Child) {
    unsafe extern "system" fn each(window: HWND, pid: LPARAM) -> BOOL {
        let mut owner = 0;
        // SAFETY: plain calls on a window the system just listed; one gone since is refused. The
        // browser's own thread does both, in this order: nothing here waits for it.
        unsafe {
            GetWindowThreadProcessId(window, &mut owner);
            if owner as LPARAM == pid && IsIconic(window) != 0 {
                ShowWindowAsync(window, SW_SHOWNOACTIVATE);
                let keep = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS;
                SetWindowPos(window, HWND_BOTTOM, 0, 0, 0, 0, keep);
            }
        }
        1
    }
    // SAFETY: the function is called with each window before this returns, with the pid as given.
    unsafe { EnumWindows(Some(each), child.pid as LPARAM) };
}

/// Starts the browser with the pipe on its fds 3 (commands in) and 4 (answers out).
pub async fn launch(program: &Path, args: &[String]) -> io::Result<(Child, Arc<Pipe>)> {
    // One that will not go keeps no other bot's browser from starting.
    let _ = tokio::time::timeout(Duration::from_secs(10), gone()).await;
    let (program, args) = (program.to_owned(), args.to_vec());
    let (child, commands, answers) =
        tokio::task::spawn_blocking(move || start(&program, &args)).await??;
    let pipe = Pipe::start(
        Box::new(tokio::fs::File::from_std(commands)),
        tokio::fs::File::from_std(answers),
    );
    Ok((child, pipe))
}

/// The started browser, this app's end for commands, and its end for answers.
fn start(program: &Path, args: &[String]) -> io::Result<(Child, std::fs::File, std::fs::File)> {
    let (commands_in, commands_out) = io::pipe()?;
    let (answers_in, answers_out) = io::pipe()?;
    let passed = [
        commands_in.as_raw_handle() as HANDLE,
        answers_out.as_raw_handle() as HANDLE,
    ];
    let job = Job::new()?;
    let jobs = [job.handle()];
    let files = runtime_files(&passed);
    let attributes = Attributes::new(&[
        (PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &passed),
        (PROC_THREAD_ATTRIBUTE_JOB_LIST, &jobs),
    ])?;
    let mut info = STARTUPINFOEXW::default();
    info.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    // No standard input or output: the handles named by this flag stay empty.
    info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    info.StartupInfo.cbReserved2 = files.len() as u16;
    info.StartupInfo.lpReserved2 = files.as_ptr().cast_mut();
    info.lpAttributeList = attributes.list();
    let mut line = command_line(program, args);
    let environment = environment(std::env::vars_os());
    let folder = program.parent().map(|folder| wide(folder.as_os_str()));
    let mut process = PROCESS_INFORMATION::default();
    // The browser's two ends can be inherited from here until they are closed below: no other
    // program may start meanwhile (`starting`).
    let alone = starting();
    // SAFETY: every pointer is to a value that outlives the call, each string ending with a NUL
    // and the environment with two; the process's handles are ours, each closed once.
    let started = unsafe {
        let inheritable = passed.iter().all(|handle| {
            SetHandleInformation(*handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) != 0
        });
        let made = inheritable
            && CreateProcessW(
                wide(program.as_os_str()).as_ptr(),
                line.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
                CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
                environment.as_ptr().cast::<c_void>(),
                folder
                    .as_ref()
                    .map_or(std::ptr::null(), |folder| folder.as_ptr()),
                &raw const info.StartupInfo,
                &mut process,
            ) != 0;
        if made {
            CloseHandle(process.hThread);
            Ok(OwnedHandle::from_raw_handle(process.hProcess))
        } else {
            Err(io::Error::last_os_error())
        }
    };
    // The browser holds its ends now; with ours closed, its exit closes the pipe here.
    drop((commands_in, answers_out));
    drop(alone);
    let child = Child {
        pid: process.dwProcessId,
        process: started?,
        job,
    };
    Ok((
        child,
        OwnedHandle::from(commands_out).into(),
        OwnedHandle::from(answers_in).into(),
    ))
}

/// What a new process is started with besides the start information: the handles it inherits and
/// the job it is in.
struct Attributes<'a> {
    list: Vec<usize>,
    /// The system reads the values when the process starts.
    _values: std::marker::PhantomData<&'a [HANDLE]>,
}

impl<'a> Attributes<'a> {
    fn new(values: &[(u32, &'a [HANDLE])]) -> io::Result<Self> {
        let count = values.len() as u32;
        let mut size = 0;
        // SAFETY: asked first for the size, then given that much room, aligned for pointers; each
        // value lives as long as this list, which is ended when it is dropped.
        unsafe {
            InitializeProcThreadAttributeList(std::ptr::null_mut(), count, 0, &mut size);
            let mut list = vec![0usize; size.div_ceil(size_of::<usize>())];
            if InitializeProcThreadAttributeList(list.as_mut_ptr().cast(), count, 0, &mut size) == 0
            {
                return Err(io::Error::last_os_error());
            }
            let attributes = Self {
                list,
                _values: std::marker::PhantomData,
            };
            for (attribute, value) in values {
                let set = UpdateProcThreadAttribute(
                    attributes.list(),
                    0,
                    *attribute as usize,
                    value.as_ptr().cast::<c_void>(),
                    size_of_val(*value),
                    std::ptr::null_mut(),
                    std::ptr::null(),
                );
                if set == 0 {
                    return Err(io::Error::last_os_error());
                }
            }
            Ok(attributes)
        }
    }

    fn list(&self) -> *mut c_void {
        self.list.as_ptr().cast_mut().cast()
    }
}

impl Drop for Attributes<'_> {
    fn drop(&mut self) {
        // SAFETY: a list this value set up, ended once.
        unsafe { DeleteProcThreadAttributeList(self.list()) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stack_fetch::tests::scratch;
    use std::fs::File;
    use std::io::{BufRead, Read, Write};
    use std::os::windows::io::AsHandle;
    use std::process::{Command, Stdio};
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;
    use windows_sys::Win32::System::Threading::{CREATE_BREAKAWAY_FROM_JOB, CREATE_NO_WINDOW};
    use windows_sys::Win32::UI::Shell::CommandLineToArgvW;

    /// The arguments that run one of the `stand_in` tests below in a process of its own.
    fn stand_in(name: &str) -> (PathBuf, Vec<String>) {
        let (_, module) = module_path!().split_once("::").unwrap();
        let name = format!("{module}::stand_in_{name}");
        let args = [name.as_str(), "--exact", "--ignored", "--nocapture"];
        (
            std::env::current_exe().unwrap(),
            args.map(str::to_owned).to_vec(),
        )
    }

    fn until_nul(from: &mut File) -> Option<String> {
        let mut text = Vec::new();
        let mut byte = [0u8];
        loop {
            match from.read(&mut byte) {
                Ok(1) if byte[0] == 0 => return Some(String::from_utf8(text).unwrap()),
                Ok(1) => text.push(byte[0]),
                _ => return None,
            }
        }
    }

    fn ask(commands: &mut File, answers: &mut File, text: &str) -> String {
        commands.write_all(format!("{text}\0").as_bytes()).unwrap();
        until_nul(answers).expect("an answer on the browser's pipe")
    }

    /// A program that runs on for minutes.
    fn sleeper(flags: u32) -> io::Result<std::process::Child> {
        use std::os::windows::process::CommandExt;
        Command::new("powershell")
            .args(["-NoProfile", "-Command", "Start-Sleep 300"])
            .creation_flags(CREATE_NO_WINDOW | flags)
            .spawn()
    }

    #[test]
    #[ignore = "a browser for the tests below, which start it"]
    fn stand_in_browser() {
        unsafe extern "C" {
            fn _get_osfhandle(fd: i32) -> isize;
        }
        // SAFETY: the files this process was started with, used here alone.
        let [mut commands, mut answers] =
            [3, 4].map(|fd| unsafe { File::from_raw_handle(_get_osfhandle(fd) as HANDLE) });
        while let Some(asked) = until_nul(&mut commands) {
            let answer = match asked.split_once(' ') {
                Some(("start", _)) => sleeper(0).unwrap().id().to_string(),
                Some(("leave", _)) => sleeper(CREATE_BREAKAWAY_FROM_JOB)
                    .map_or("held", |_| "left")
                    .to_owned(),
                // The file a handle of that number is in this process.
                Some(("handle", number)) => {
                    let handle = number.parse::<usize>().unwrap() as HANDLE;
                    let mut path = [0u16; 1024];
                    // SAFETY: a number that is no handle here is refused; the path fits.
                    let length =
                        unsafe { GetFinalPathNameByHandleW(handle, path.as_mut_ptr(), 1024, 0) };
                    String::from_utf16_lossy(&path[..length as usize])
                }
                _ => asked,
            };
            answers.write_all(format!("{answer}\0").as_bytes()).unwrap();
        }
    }

    /// Its DevTools pipe reaches the browser, and nothing else this app has open does, not even
    /// what could be inherited.
    #[test]
    fn it_inherits_its_pipe_and_nothing_else() {
        let dir = scratch("browser-handles");
        let secret = File::create(dir.join("secret")).unwrap();
        let handle = secret.as_raw_handle() as HANDLE;
        // SAFETY: a plain call on a file of this test's.
        let set = unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) };
        assert_ne!(set, 0);
        let (program, args) = stand_in("browser");
        let (_child, mut commands, mut answers) = start(&program, &args).unwrap();
        assert_eq!(ask(&mut commands, &mut answers, "hello"), "hello");
        let number = format!("handle {}", handle as usize);
        let there = ask(&mut commands, &mut answers, &number);
        assert!(!there.ends_with("secret"), "the browser has {there}");
    }

    /// Stopping the browser ends what it started, which cannot leave its job.
    #[tokio::test]
    async fn everything_it_starts_ends_with_it() {
        let (program, args) = stand_in("browser");
        let (mut child, mut commands, mut answers) = start(&program, &args).unwrap();
        let started: u32 = ask(&mut commands, &mut answers, "start it")
            .parse()
            .unwrap();
        assert_eq!(ask(&mut commands, &mut answers, "leave it"), "held");
        let running = child.processes();
        for pid in [child.id().unwrap(), started] {
            assert!(running.contains(&pid), "{pid} in {running:?}");
        }
        kill(&mut child);
        tokio::time::timeout(Duration::from_secs(10), child.wait())
            .await
            .expect("all of it ended")
            .unwrap();
        assert!(child.processes().is_empty());
    }

    /// A process still closing its files when the next browser starts would leave it the profile in
    /// use. Here one that runs on stands for it.
    #[tokio::test]
    async fn a_browser_starts_once_the_last_one_is_wholly_gone() {
        let mut last = sleeper(0).unwrap();
        let handle = last.as_handle().try_clone_to_owned().unwrap();
        ENDING.lock().unwrap().push(handle);
        let (program, args) = stand_in("browser");
        let mut next = Box::pin(launch(&program, &args));
        let early = tokio::time::timeout(Duration::from_secs(1), &mut next).await;
        assert!(early.is_err(), "it started beside the last one");
        last.kill().unwrap();
        let (mut child, _pipe) = next.await.unwrap();
        kill(&mut child);
        child.wait().await.unwrap();
    }

    #[test]
    #[ignore = "the app for the test below, which kills it"]
    fn stand_in_app() {
        let (program, args) = stand_in("browser");
        let (child, mut commands, mut answers) = start(&program, &args).unwrap();
        ask(&mut commands, &mut answers, "start it");
        println!("\nRUNNING {:?}", child.processes());
        std::thread::sleep(Duration::from_secs(300));
    }

    /// The app is killed, and runs nothing of its own after: the system ends the browser and what
    /// it started.
    #[test]
    fn it_ends_with_the_app_however_the_app_ends() {
        let (program, args) = stand_in("app");
        let mut app = Command::new(program)
            .args(args)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let running = std::io::BufReader::new(app.stdout.take().unwrap())
            .lines()
            .map_while(Result::ok)
            .find_map(|line| line.strip_prefix("RUNNING ").map(str::to_owned))
            .unwrap();
        // Opened while they run, so none is another program given the same number later.
        let running: Vec<HANDLE> = running
            .trim_matches(['[', ']'])
            .split(", ")
            // SAFETY: plain calls; the handles are closed below.
            .map(|pid| unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid.parse().unwrap()) })
            .collect();
        assert!(running.len() > 1 && running.iter().all(|process| !process.is_null()));
        app.kill().unwrap();
        app.wait().unwrap();
        for process in running {
            // SAFETY: a handle opened above, closed once.
            let ended = unsafe {
                let ended = WaitForSingleObject(process, 10_000);
                CloseHandle(process);
                ended
            };
            assert_eq!(ended, 0, "a process of the browser's outlived the app");
        }
    }

    #[test]
    fn only_this_user_can_open_the_profile_and_what_is_in_it() {
        let folder = scratch("browser-private").join("profile");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("before"), "x").unwrap();
        // Everyone may open it, with what is in it.
        let granted = Command::new("icacls")
            .arg(&folder)
            .args(["/grant", "*S-1-1-0:(OI)(CI)F", "/T"])
            .stdout(Stdio::null())
            .status()
            .unwrap();
        assert!(granted.success());
        private_folder(&folder).unwrap();
        std::fs::write(folder.join("after"), "x").unwrap();
        let access = |path: &Path| {
            Descriptor::of(&wide(path.as_os_str()))
                .unwrap()
                .access()
                .unwrap()
        };
        let (protected, entries) = access(&folder);
        assert!(protected, "nothing comes from the folder above");
        let user = entries
            .strip_prefix("(A;OICI;FA;;;")
            .and_then(|rest| rest.strip_suffix(')'))
            .unwrap_or_else(|| panic!("{entries}"));
        // The built-in administrator is written by a short name.
        assert!(user == this_user().unwrap() || user == "LA", "{entries}");
        for file in ["before", "after"] {
            let (_, entries) = access(&folder.join(file));
            assert_eq!(entries, format!("(A;ID;FA;;;{user})"), "{file}");
        }
    }

    #[test]
    #[ignore = "the app for the test below, which sets its variables"]
    fn stand_in_finder() {
        println!("\nFOUND {:?}", installed().collect::<Vec<_>>());
    }

    /// The folders programs are installed in come from the system: a program running as this user
    /// that sets the app's variables, or fills a folder on its PATH, gets no browser of its own
    /// started.
    #[test]
    fn a_browser_is_looked_for_only_where_the_system_installs_it() {
        let dir = scratch("browser-find");
        for browser in BROWSERS {
            let program = dir.join(browser);
            std::fs::create_dir_all(program.parent().unwrap()).unwrap();
            std::fs::write(&program, "x").unwrap();
            std::fs::write(dir.join(program.file_name().unwrap()), "x").unwrap();
        }
        let (program, args) = stand_in("finder");
        let mut app = Command::new(program);
        app.args(args);
        for name in [
            "PATH",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramW6432",
            "LOCALAPPDATA",
        ] {
            app.env(name, &dir);
        }
        let out = String::from_utf8(app.output().unwrap().stdout).unwrap();
        let found = format!("\nFOUND {:?}", installed().collect::<Vec<_>>());
        assert!(out.contains(&found), "{out}");
        assert!(!found.contains("browser-find"), "{found}");

        // One a link leads out of the folder is no installed one.
        let [chrome, _, edge] = BROWSERS else {
            unreachable!()
        };
        assert_eq!(installed_in(&dir, edge), Some(dir.join(edge)));
        let folder = dir.join("Programs");
        std::fs::create_dir(&folder).unwrap();
        crate::stack_os::windows::junction(&folder.join("Google"), &dir.join("Google")).unwrap();
        assert!(folder.join(chrome).is_file());
        assert_eq!(installed_in(&folder, chrome), None);
    }

    #[test]
    fn its_arguments_arrive_as_given() {
        let args = [
            r"--user-data-dir=C:\Users\Ada Lovelace\AppData\Local\x",
            r#"a "quoted\" one\\"#,
            r"ends with \",
            "",
        ]
        .map(str::to_owned);
        let program = Path::new(r"C:\Program Files\b.exe");
        let line = command_line(program, &args);
        let mut count = 0;
        // SAFETY: the line ends with a NUL; the system's list holds `count` strings that do too.
        let split: Vec<String> = unsafe {
            let list = CommandLineToArgvW(line.as_ptr(), &mut count);
            let split = (0..count as usize)
                .map(|at| string(*list.add(at)).into_string().unwrap())
                .collect();
            LocalFree(list.cast());
            split
        };
        assert_eq!(split[0], program.to_str().unwrap());
        assert_eq!(split[1..], args);
    }

    #[test]
    fn only_the_variables_a_browser_needs_reach_it() {
        let vars = [
            ("Path", "p"),
            ("SSLKEYLOGFILE", "k"),
            ("appdata", "a"),
            ("CHROME_LOG_FILE", "l"),
        ];
        let block = environment(vars.iter().map(|(name, value)| (name.into(), value.into())));
        assert_eq!(String::from_utf16(&block).unwrap(), "APPDATA=a\0PATH=p\0\0");
    }
}
