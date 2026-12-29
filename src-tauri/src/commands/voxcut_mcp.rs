//! Opt-in loopback bridge for the stdio adapter. Only the editor owns timeline mutations.
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Manager, State, WebviewWindow};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    sync::oneshot,
    time::timeout,
};
use uuid::Uuid;

type Pending = Arc<Mutex<Option<(String, oneshot::Sender<Value>)>>>;

#[derive(Default)]
pub struct EditorBridge {
    session: Mutex<Option<Session>>,
    pending: Pending,
}

struct Session {
    file: PathBuf,
    task: tauri::async_runtime::JoinHandle<()>,
    token: String,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.task.abort();
        // Another instance may own the current discovery file.
        if std::fs::read_to_string(&self.file).is_ok_and(|data| data.contains(&self.token)) {
            let _ = std::fs::remove_file(&self.file);
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Call {
    token: String,
    name: String,
    arguments: Value,
}

fn decode(line: &[u8], token: &str) -> Option<Call> {
    if line.last() != Some(&b'\n') || line.len() > 16384 {
        return None;
    }
    let call: Call = serde_json::from_slice(line).ok()?;
    if call.token != token
        || !call.arguments.is_object()
        || !matches!(
            call.name.as_str(),
            "project_get_state"
                | "timeline_get"
                | "vv_add_dialogue"
                | "vv_update_dialogue"
                | "vv_get_job"
                | "timeline_move_clip"
                | "timeline_trim_clip"
                | "timeline_split_clip"
        )
    {
        return None;
    }
    Some(call)
}

async fn serve(
    mut socket: TcpStream,
    token: &str,
    replies: &Pending,
    channel: &Channel<Value>,
) -> Option<()> {
    let mut line = Vec::new();
    let mut reader = BufReader::new((&mut socket).take(16385));
    timeout(Duration::from_secs(2), reader.read_until(b'\n', &mut line))
        .await
        .ok()?
        .ok()?;
    let call = decode(&line, token)?;
    let id = Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    *replies.lock().ok()? = Some((id.clone(), tx));
    let sent = channel.send(json!({"id":id, "name":call.name, "arguments":call.arguments}));
    let result = if sent.is_ok() {
        timeout(Duration::from_secs(8), rx)
            .await
            .ok()
            .and_then(Result::ok)
    } else {
        None
    };
    {
        let mut pending = replies.lock().ok()?;
        if pending.as_ref().is_some_and(|(key, _)| key == &id) {
            pending.take();
        }
    }
    let response = serde_json::to_vec(&result?).ok()?;
    if response.len() > 8 * 1024 * 1024 {
        return None;
    }
    timeout(Duration::from_secs(3), socket.write_all(&response))
        .await
        .ok()?
        .ok()?;
    Some(())
}

#[tauri::command]
pub async fn voxcut_mcp_start(
    app: AppHandle,
    window: WebviewWindow,
    channel: Channel<Value>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("mcp_unavailable".into());
    }
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "mcp_bind")?;
    let port = listener.local_addr().map_err(|_| "mcp_bind")?.port();
    let directory = app.path().app_local_data_dir().map_err(|_| "mcp_data")?;
    let file = directory.join("voxcut-mcp.json");
    let token = Uuid::new_v4().simple().to_string();
    let state = app.state::<EditorBridge>();
    let mut session = state.session.lock().map_err(|_| "mcp_state")?;
    if session.is_some() {
        return Err("mcp_already_active".into());
    }
    std::fs::create_dir_all(&directory).map_err(|_| "mcp_data")?;
    let temporary = directory.join(format!(".{}.tmp", Uuid::new_v4()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let data = json!({"port":port,"token":token}).to_string();
    let mut output = options.open(&temporary).map_err(|_| "mcp_data")?;
    use std::io::Write;
    let written = output.write_all(data.as_bytes());
    drop(output);
    if written
        .and_then(|_| std::fs::rename(&temporary, &file))
        .is_err()
    {
        let _ = std::fs::remove_file(temporary);
        return Err("mcp_data".into());
    }
    let replies = Arc::clone(&state.pending);
    let secret = token.clone();
    let task = tauri::async_runtime::spawn(async move {
        // Serialize requests and bound all reads. Synthesis returns a job immediately.
        while let Ok((socket, _)) = listener.accept().await {
            serve(socket, &secret, &replies, &channel).await;
        }
    });
    *session = Some(Session { file, task, token });
    Ok(())
}

#[tauri::command]
pub fn voxcut_mcp_stop(state: State<'_, EditorBridge>) -> Result<(), String> {
    state.session.lock().map_err(|_| "mcp_state")?.take();
    state.pending.lock().map_err(|_| "mcp_state")?.take();
    Ok(())
}

#[tauri::command]
pub fn voxcut_mcp_reply(state: State<'_, EditorBridge>, id: String, response: Value) {
    if let Ok(mut pending) = state.pending.lock() {
        if pending.as_ref().is_some_and(|(key, _)| key == &id) {
            if let Some((_, sender)) = pending.take() {
                let _ = sender.send(response);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_authenticated_bounded_tool_calls() {
        let line = b"{\"token\":\"session\",\"name\":\"timeline_get\",\"arguments\":{}}\n";
        assert!(decode(line, "session").is_some());
        assert!(decode(line, "other").is_none());
        assert!(decode(&line[..line.len() - 1], "session").is_none());
        assert!(decode(
            b"{\"token\":\"session\",\"name\":\"project_save\",\"arguments\":{}}\n",
            "session"
        )
        .is_none());
        let mut large = vec![b' '; 16384];
        large.extend_from_slice(line);
        assert!(decode(&large, "session").is_none());
    }
}
