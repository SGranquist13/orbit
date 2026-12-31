//! Keep agent and command trees tied to Orbit, including after a forced exit.

#[cfg(windows)]
mod windows {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
    use std::sync::OnceLock;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob, JobObjectBasicAccountingInformation, JobObjectBasicProcessIdList,
        JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE};

    fn create() -> std::io::Result<OwnedHandle> {
        // Null security attributes make the handle non-inheritable: only Orbit owns it.
        // SAFETY: null attributes and name create an unnamed job with default security.
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: CreateJobObjectW returned a new, valid handle owned by this function.
        let job = unsafe { OwnedHandle::from_raw_handle(handle) };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the buffer has the layout and size required by this information class.
        if unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error());
        }
        Ok(job)
    }

    pub(super) fn job() -> Option<&'static OwnedHandle> {
        // Statics are never dropped. Windows closes this handle when Orbit exits (even
        // taskkill /F), killing all assigned children and their descendants.
        static JOB: OnceLock<Option<OwnedHandle>> = OnceLock::new();
        JOB.get_or_init(|| create().map_err(|e| eprintln!("could not create Orbit child job: {e}")).ok()).as_ref()
    }

    pub(super) fn assign(process: RawHandle) {
        if let Some(job) = job() {
            // Orbit itself stays outside the job so ShellExecute/opener-launched browsers,
            // Explorer and editors survive it. Only agents/git/check commands are assigned;
            // their descendants inherit membership. Plain spawns accept a small race between spawn and
            // assignment; `spawn_tree` and `spawn_std_held` close it by starting the process suspended.
            // SAFETY: both handles are live for this call; assignment does not take ownership.
            if unsafe { AssignProcessToJobObject(job.as_raw_handle(), process) } == 0 {
                eprintln!("could not assign child to Orbit job: {}", std::io::Error::last_os_error());
            }
        }
    }

    pub(super) fn own(process: RawHandle) -> std::io::Result<OwnedHandle> {
        let job = create()?;
        // SAFETY: both handles are live for this call; assignment does not take ownership.
        if unsafe { AssignProcessToJobObject(job.as_raw_handle(), process) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(job)
    }

    /// Longest `end` waits. What is left then ends by itself.
    const END_LIMIT: std::time::Duration = std::time::Duration::from_secs(2);

    /// Ends every process in the job and waits until they are gone, usually a few milliseconds. Closing the
    /// handle alone returns before that, while they can still hold files open.
    pub(super) fn end(job: &OwnedHandle) {
        let start = std::time::Instant::now();
        // The job stops counting a process a moment before that process has closed its files, so the
        // processes themselves are waited for, and the count then catches any started since the listing.
        let members = members(job);
        // SAFETY: the handle is live for this call.
        unsafe { TerminateJobObject(job.as_raw_handle(), 1) };
        for process in &members {
            let left = END_LIMIT.saturating_sub(start.elapsed()).as_millis() as u32;
            // SAFETY: the handle is live for this call and was opened with the right to wait.
            unsafe { WaitForSingleObject(process.as_raw_handle(), left) };
        }
        while active(job) > 0 && start.elapsed() < END_LIMIT {
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
    }

    /// Handles to the processes in the job, to wait for them. A tree larger than the list is cut off there.
    fn members(job: &OwnedHandle) -> Vec<OwnedHandle> {
        // JOBOBJECT_BASIC_PROCESS_ID_LIST, whose list has no fixed length: two u32 counts, then the ids.
        #[repr(C)]
        struct Ids {
            assigned: u32,
            listed: u32,
            ids: [usize; 256],
        }
        let mut found = Ids { assigned: 0, listed: 0, ids: [0; 256] };
        // SAFETY: the buffer has the layout this information class writes and its real size is passed. When
        // the job holds more than fits, the call fails but still fills in what does.
        unsafe {
            QueryInformationJobObject(
                job.as_raw_handle(),
                JobObjectBasicProcessIdList,
                (&mut found as *mut Ids).cast(),
                std::mem::size_of_val(&found) as u32,
                std::ptr::null_mut(),
            )
        };
        found.ids[..(found.listed as usize).min(256)]
            .iter()
            .filter_map(|id| {
                // SAFETY: opening by id has no preconditions; a null result is handled.
                let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, *id as u32) };
                if process.is_null() {
                    return None;
                }
                // SAFETY: OpenProcess returned a new, valid handle owned by this function.
                let process = unsafe { OwnedHandle::from_raw_handle(process) };
                // The id may already belong to a program that has nothing to do with this job.
                let mut ours = 0;
                // SAFETY: both handles are live and `ours` outlives the call.
                let known = unsafe { IsProcessInJob(process.as_raw_handle(), job.as_raw_handle(), &mut ours) };
                (known != 0 && ours != 0).then_some(process)
            })
            .collect()
    }

    /// Processes still in the job; 0 when that cannot be told.
    fn active(job: &OwnedHandle) -> u32 {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // SAFETY: the buffer has the layout and size required by this information class.
        let known = unsafe {
            QueryInformationJobObject(
                job.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                std::mem::size_of_val(&info) as u32,
                std::ptr::null_mut(),
            )
        };
        if known == 0 { 0 } else { info.ActiveProcesses }
    }

    #[link(name = "ntdll", kind = "raw-dylib")]
    extern "system" {
        fn NtResumeProcess(process: RawHandle) -> i32;
    }

    /// Lets a process that was created suspended run.
    pub(super) fn resume(process: RawHandle) -> std::io::Result<()> {
        // SAFETY: the handle is live for this call and came from CreateProcess, with full access.
        let status = unsafe { NtResumeProcess(process) };
        if status < 0 {
            return Err(std::io::Error::other(format!("could not start the process (status {status:#x})")));
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn creates_kill_on_close_job() {
            super::create().expect("Windows child job can be created and configured");
        }
    }
}

/// A job of one command's own, nested in Orbit's: dropping it ends the command's whole tree.
#[cfg(windows)]
#[derive(Debug)]
pub struct Job(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        windows::end(&self.0);
    }
}

#[cfg(windows)]
impl Job {
    /// None (and a log line) if the job cannot be made; Orbit's own job still holds the process.
    fn of(process: std::os::windows::io::RawHandle) -> Option<Job> {
        windows::own(process).map_err(|e| eprintln!("could not give a process its own job: {e}")).ok().map(Job)
    }
}

/// An agent session's whole process tree: a process group of its own on Unix, a nested job of its own
/// on Windows. Dropping it ends whatever the agent started and left running.
pub struct Tree {
    #[cfg(not(windows))]
    leader: Option<u32>,
    #[cfg(windows)]
    _job: Option<Job>,
}

/// CREATE_NO_WINDOW and CREATE_SUSPENDED: the process joins its jobs before it runs a single
/// instruction, so nothing it starts can be outside them.
#[cfg(windows)]
const HELD: u32 = 0x0800_0000 | 0x0000_0004;

#[cfg(windows)]
fn admit(process: std::os::windows::io::RawHandle) -> std::io::Result<Option<Job>> {
    windows::assign(process);
    let job = Job::of(process);
    windows::resume(process)?;
    Ok(job)
}

/// Spawns `cmd` in a process tree of its own. Used through `process::spawn_tree`.
pub(super) fn spawn_tree(cmd: &mut tokio::process::Command) -> std::io::Result<(tokio::process::Child, Tree)> {
    #[cfg(unix)]
    cmd.process_group(0);
    #[cfg(windows)]
    cmd.creation_flags(HELD);
    #[allow(unused_mut)]
    let mut child = cmd.spawn()?;
    #[cfg(windows)]
    let tree = match child.raw_handle().map(admit) {
        Some(Ok(job)) => Tree { _job: job },
        Some(Err(e)) => {
            let _ = child.start_kill();
            return Err(e);
        }
        None => Tree { _job: None },
    };
    #[cfg(not(windows))]
    let tree = Tree { leader: child.id() };
    Ok((child, tree))
}

/// As [`spawn_tree`], for a blocking command. The job is `None` off Windows, where the caller made a
/// process group.
#[cfg(windows)]
pub(super) fn spawn_std_held(cmd: &mut std::process::Command) -> std::io::Result<(std::process::Child, Option<Job>)> {
    use std::os::windows::{io::AsRawHandle, process::CommandExt};
    let mut child = cmd.creation_flags(HELD).spawn()?;
    match admit(child.as_raw_handle()) {
        Ok(job) => Ok((child, job)),
        Err(e) => {
            let _ = child.kill();
            Err(e)
        }
    }
}

#[cfg(not(windows))]
impl Drop for Tree {
    fn drop(&mut self) {
        if let Some(pid) = self.leader {
            crate::checks::kill_tree(pid);
        }
    }
}

pub fn init() {
    #[cfg(windows)]
    let _ = windows::job();
}

pub fn track(child: &tokio::process::Child) {
    #[cfg(windows)]
    if let Some(handle) = child.raw_handle() {
        windows::assign(handle);
    }
    #[cfg(not(windows))]
    let _ = child;
}

pub fn track_std(child: &std::process::Child) {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        windows::assign(child.as_raw_handle());
    }
    #[cfg(not(windows))]
    let _ = child;
}

#[cfg(all(test, windows))]
mod tree_tests {
    #[tokio::test]
    async fn the_processes_are_gone_when_the_drop_returns() {
        let mut cmd = tokio::process::Command::new("ping");
        cmd.args(["-n", "60", "127.0.0.1"]).stdout(std::process::Stdio::null());
        for _ in 0..50 {
            let (mut child, tree) = super::spawn_tree(&mut cmd).unwrap();
            assert!(child.try_wait().unwrap().is_none());
            drop(tree);
            assert!(child.try_wait().unwrap().is_some(), "still running after the drop");
        }
    }

    #[tokio::test]
    async fn dropping_a_session_tree_ends_what_the_session_started() {
        let tmp = tempfile::tempdir().unwrap();
        let written = || std::fs::metadata(tmp.path().join("beat.txt")).map_or(0, |m| m.len());
        let mut cmd = tokio::process::Command::new("cmd");
        // Writes about once a second. A single late write would prove nothing: the job ends its processes
        // one by one, so a cmd whose ping ended first may still get to its next command.
        std::fs::write(tmp.path().join("beat.cmd"), "@echo off\r\n:again\r\necho x>> beat.txt\r\nping -n 2 127.0.0.1 >nul\r\ngoto again\r\n").unwrap();
        cmd.raw_arg(r"/D /C start /b cmd /D /C .\beat.cmd & ping -n 60 127.0.0.1 >nul").current_dir(tmp.path());
        let (mut child, tree) = super::spawn_tree(&mut cmd).unwrap();
        for _ in 0..50 {
            if written() > 4 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        assert!(written() > 4, "the inner process never ran, so this would prove nothing");
        child.kill().await.unwrap();
        drop(tree);
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        let then = written();
        tokio::time::sleep(std::time::Duration::from_secs(4)).await;
        assert_eq!(written(), then, "it is still writing");
    }
}
