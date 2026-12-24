//! One Waft per data directory, as the desktop's single-instance plugin keeps one per user
//! (tauri-plugin-single-instance on Windows and Linux, LaunchServices on the Mac): a second
//! launch hands its wish to the first, which shows its window (not when the launch asked for
//! `--minimized`), and exits.
//!
//! Scoped to the `--data-dir`: the first instance holds a lock on `native-instance.lock` there
//! and listens on a loopback port it writes, with a random token, to `native-instance`. A
//! launch on another data directory never meets it. The sample mailbox (no data directory)
//! is not limited. Older Tauri builds do not participate in this lock.

use std::fs::File;
use std::io::{self, BufRead, BufReader, Read as _, Write as _};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::time::{Duration, Instant};

use super::{send, SystemEvent};

const LOCK_FILE: &str = "native-instance.lock";
const ADDRESS_FILE: &str = "native-instance";
const MAX_LINE_LEN: usize = crate::compose::mailto::MAX_MAILTO_LEN + 1024;

/// What a second launch asked the running instance to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LaunchWish {
    Show,
    Background,
    Mailto(String),
}

/// The optional handover channel. Losing this channel must never release the data lock.
pub struct Instance {
    listener: TcpListener,
    token: String,
}

/// What a launch found.
pub enum Claim {
    /// This is the first instance.
    First { lock: File, instance: Option<Instance> },
    /// Another instance holds the data directory and was told about this launch.
    Handed,
    /// Another process still owns the directory but could not acknowledge the handover.
    Busy,
}

fn token() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// The caller checks and resolves the data directory before opening any file here.
pub fn claim(dir: &Path, minimized: bool, mailto: Option<&str>) -> io::Result<Claim> {
    let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join(LOCK_FILE))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => {
            if hand_over(dir, minimized, mailto).is_ok() {
                return Ok(Claim::Handed);
            }
            // The owner might have exited during handover. Starting is safe only
            // after actually acquiring the lock, including on a slow first launch.
            match lock.try_lock() {
                Ok(()) => {}
                Err(std::fs::TryLockError::WouldBlock) => return Ok(Claim::Busy),
                Err(std::fs::TryLockError::Error(error)) => return Err(error),
            }
        }
        Err(std::fs::TryLockError::Error(error)) => return Err(error),
    }
    let instance = publish(dir).inspect_err(|e| eprintln!("Waft launch handover unavailable: {}", e.kind())).ok();
    Ok(Claim::First { lock, instance })
}

fn publish(dir: &Path) -> io::Result<Instance> {
    let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))?;
    let address = listener.local_addr()?;
    let token = token();
    // Written whole, then renamed into place: a second launch never reads half of it.
    let partial = dir.join(format!("{ADDRESS_FILE}.partial"));
    std::fs::write(&partial, format!("{} {token}", address.port()))?;
    std::fs::rename(&partial, dir.join(ADDRESS_FILE))?;
    Ok(Instance { listener, token })
}

fn sanitize_mailto(url: &str) -> Option<String> {
    if !crate::compose::mailto::is_valid_mailto_url(url) {
        return None;
    }
    let cleaned: String = url.trim().chars().filter(|&c| !c.is_control()).collect();
    crate::compose::mailto::is_valid_mailto_url(&cleaned).then_some(cleaned)
}

/// Tells the first instance about this launch: `show`, `background`, or `mailto <url>`.
fn hand_over(dir: &Path, minimized: bool, mailto: Option<&str>) -> std::io::Result<()> {
    let command = match mailto {
        Some(raw) => match sanitize_mailto(raw) {
            Some(url) => format!("mailto {url}"),
            None => {
                eprintln!("[waftmail-native] ignoring invalid or oversized mailto URL during launch handover");
                if minimized { "background".to_owned() } else { "show".to_owned() }
            }
        },
        None if minimized => "background".to_owned(),
        None => "show".to_owned(),
    };
    let started = Instant::now();
    loop {
        // The first instance may still be starting: its address comes a moment after its lock.
        let attempt = (|| {
            let text = std::fs::read_to_string(dir.join(ADDRESS_FILE))?;
            let (port, token) = text.split_once(' ').ok_or(std::io::ErrorKind::InvalidData)?;
            let port: u16 = port.parse().map_err(|_| std::io::ErrorKind::InvalidData)?;
            let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_secs(2))?;
            stream.set_read_timeout(Some(Duration::from_secs(2)))?;
            writeln!(stream, "{} {command}", token.trim())?;
            let mut answer = String::new();
            stream.read_to_string(&mut answer)?;
            if answer.trim() == "ok" {
                Ok(())
            } else {
                Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
            }
        })();
        match attempt {
            Ok(()) => return Ok(()),
            Err(_) if started.elapsed() < Duration::from_secs(3) => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(e),
        }
    }
}

/// What a second launch asked for, if its token is right.
pub fn read_request(line: &str, token: &str) -> Option<LaunchWish> {
    let (given, wish) = line.trim().split_once(' ')?;
    if given != token {
        return None;
    }
    match wish {
        "show" => Some(LaunchWish::Show),
        "background" => Some(LaunchWish::Background),
        _ => wish.strip_prefix("mailto ").and_then(sanitize_mailto).map(LaunchWish::Mailto),
    }
}

impl Instance {
    /// Listens for later launches for the rest of the run: each shows the window (as the
    /// desktop's plugin callback does) unless it asked for the background, or opens a `mailto:`
    /// compose window.
    pub fn listen(self) {
        let Instance { listener, token } = self;
        if let Err(error) = std::thread::Builder::new()
            .name("waft-single-instance".into())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    let mut reader = BufReader::new(&stream);
                    let mut line = String::new();
                    if reader.by_ref().take((MAX_LINE_LEN + 1) as u64).read_line(&mut line).is_err() || line.len() > MAX_LINE_LEN {
                        continue;
                    }
                    let Some(wish) = read_request(&line, &token) else { continue };
                    let _ = (&stream).write_all(b"ok\n");
                    match wish {
                        LaunchWish::Show => {
                            eprintln!("[waftmail-native] another launch on this data directory (show)");
                            send(SystemEvent::Show);
                        }
                        LaunchWish::Background => {
                            eprintln!("[waftmail-native] another launch on this data directory (background)");
                        }
                        LaunchWish::Mailto(url) => {
                            eprintln!("[waftmail-native] another launch on this data directory (mailto)");
                            send(SystemEvent::OpenMailto(url));
                        }
                    }
                }
            })
        {
            eprintln!("Waft launch listener unavailable: {}", error.kind());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_right_token_is_heard() {
        assert_eq!(read_request("abc show\n", "abc"), Some(LaunchWish::Show));
        assert_eq!(read_request("abc background", "abc"), Some(LaunchWish::Background));
        assert_eq!(
            read_request("abc mailto mailto:alice@example.com?subject=Hi\n", "abc"),
            Some(LaunchWish::Mailto("mailto:alice@example.com?subject=Hi".to_owned()))
        );
        assert_eq!(read_request("abc mailto https://example.com", "abc"), None);
        assert_eq!(read_request("abd show", "abc"), None);
        assert_eq!(read_request("abc quit", "abc"), None);
        assert_eq!(read_request("", "abc"), None);
    }

    #[test]
    fn a_second_claim_on_the_same_folder_is_handed_to_the_first() {
        let dir = std::env::temp_dir().join(format!("waft-single-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let Claim::First { lock, instance: Some(first) } = claim(&dir, false, None).unwrap() else { panic!("the first claim must win") };
        let token = first.token.clone();
        let listener = first.listener.try_clone().unwrap();
        // The first instance answers one launch.
        let answered = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(&stream).read_line(&mut line).unwrap();
            let wish = read_request(&line, &token);
            (&stream).write_all(b"ok\n").unwrap();
            wish
        });
        assert!(matches!(claim(&dir, true, None).unwrap(), Claim::Handed));
        assert_eq!(answered.join().unwrap(), Some(LaunchWish::Background));
        // A mailto launch hands its URL over to the first instance.
        let token2 = first.token.clone();
        let listener2 = first.listener.try_clone().unwrap();
        let answered2 = std::thread::spawn(move || {
            let (stream, _) = listener2.accept().unwrap();
            let mut line = String::new();
            BufReader::new(&stream).read_line(&mut line).unwrap();
            let wish = read_request(&line, &token2);
            (&stream).write_all(b"ok\n").unwrap();
            wish
        });
        assert!(matches!(claim(&dir, false, Some("mailto:bob@example.com?subject=Test")).unwrap(), Claim::Handed));
        assert_eq!(
            answered2.join().unwrap(),
            Some(LaunchWish::Mailto("mailto:bob@example.com?subject=Test".to_owned()))
        );
        // Another folder is another instance.
        let other = dir.join("other");
        std::fs::create_dir(&other).unwrap();
        assert!(matches!(claim(&other, false, None).unwrap(), Claim::First { .. }));
        drop(first);
        drop(lock);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_address_publish_does_not_release_the_data_lock() {
        let dir = std::env::temp_dir().join(format!("waft-no-listener-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let partial = dir.join(format!("{ADDRESS_FILE}.partial"));
        std::fs::create_dir(&partial).unwrap();
        let Claim::First { lock, instance: None } = claim(&dir, false, None).unwrap() else { panic!("expected lock only") };
        std::fs::remove_dir(partial).unwrap();
        let contender = std::fs::OpenOptions::new().write(true).open(dir.join(LOCK_FILE)).unwrap();
        assert!(matches!(contender.try_lock(), Err(std::fs::TryLockError::WouldBlock)));
        drop(lock);
        assert!(matches!(claim(&dir, false, None).unwrap(), Claim::First { instance: Some(_), .. }));
        drop(contender);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn mailto_handover_validates_length_and_strips_controls() {
        let max = crate::compose::mailto::MAX_MAILTO_LEN;
        let prefix = "mailto:a@b.test?subject=";
        let exact = format!("{prefix}{}", "x".repeat(max - prefix.len()));
        assert_eq!(read_request(&format!("tok mailto {exact}\n"), "tok"), Some(LaunchWish::Mailto(exact.clone())));
        assert_eq!(read_request(&format!("tok mailto {exact}x\n"), "tok"), None);

        // Control chars inside a valid mailto URL are stripped before handover.
        assert_eq!(
            read_request("tok mailto mailto:a@b.test\r\n?subject=Hi\x07\n", "tok"),
            Some(LaunchWish::Mailto("mailto:a@b.test?subject=Hi".to_owned()))
        );
        // Control chars obfuscating the scheme itself are rejected.
        assert_eq!(sanitize_mailto("\x01m\x02ailto:a@b.test"), None);
        assert_eq!(read_request("tok mailto \x01mailto:a@b.test\n", "tok"), None);
    }

    #[test]
    fn listener_rejects_oversized_line_without_acknowledging() {
        let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0))).unwrap();
        let addr = listener.local_addr().unwrap();
        let instance = Instance { listener, token: "tok".to_owned() };
        instance.listen();

        let mut stream = TcpStream::connect(addr).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let oversized = format!("tok mailto mailto:a@b.test?body={}\n", "x".repeat(MAX_LINE_LEN + 64));
        let _ = stream.write_all(oversized.as_bytes());
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        assert_eq!(answer, "");
    }

    #[test]
    fn a_lock_file_error_stops_the_claim() {
        let dir = std::env::temp_dir().join(format!("waft-lock-error-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join(LOCK_FILE)).unwrap();
        assert!(claim(&dir, false, None).is_err());
        assert!(!dir.join(ADDRESS_FILE).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
