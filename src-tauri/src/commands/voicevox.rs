use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const BASE: &str = "http://127.0.0.1:50021";
const MAX_RESPONSE: usize = 32 * 1024 * 1024;

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| "voicevox_connection".into())
}

async fn response_bytes(request: reqwest::RequestBuilder) -> Result<Vec<u8>, String> {
    let mut response = request.send().await.map_err(|_| "voicevox_connection")?;
    if !response.status().is_success() {
        return Err(format!("voicevox_http_{}", response.status().as_u16()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "voicevox_connection")? {
        if bytes.len() + chunk.len() > MAX_RESPONSE {
            return Err("voicevox_response_too_large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn response_json(request: reqwest::RequestBuilder) -> Result<Value, String> {
    serde_json::from_slice(&response_bytes(request).await?)
        .map_err(|_| "voicevox_invalid_response".into())
}

#[derive(Deserialize, Serialize)]
struct SpeakerStyle {
    id: u32,
    name: String,
}

#[derive(Deserialize, Serialize)]
pub struct Speaker {
    name: String,
    speaker_uuid: String,
    styles: Vec<SpeakerStyle>,
}

#[tauri::command]
pub async fn voicevox_speakers() -> Result<Vec<Speaker>, String> {
    let value = response_json(client()?.get(format!("{BASE}/speakers"))).await?;
    serde_json::from_value(value).map_err(|_| "voicevox_invalid_response".into())
}

#[derive(Serialize)]
pub struct SpeakerIcon {
    id: u32,
    icon: Option<String>,
}

#[tauri::command]
pub async fn voicevox_speaker_icons(speaker_uuid: String) -> Result<Vec<SpeakerIcon>, String> {
    if uuid::Uuid::parse_str(&speaker_uuid).is_err() {
        return Err("voicevox_invalid_speaker".into());
    }
    let info = response_json(client()?.get(format!("{BASE}/speaker_info")).query(&[
        ("speaker_uuid", speaker_uuid.as_str()),
        ("resource_format", "base64"),
    ]))
    .await?;
    let styles = info
        .get("style_infos")
        .and_then(Value::as_array)
        .ok_or("voicevox_invalid_response")?;
    Ok(styles
        .iter()
        .filter_map(|style| {
            let id = u32::try_from(style.get("id")?.as_u64()?).ok()?;
            let icon = style
                .get("icon")
                .and_then(Value::as_str)
                .filter(|image| {
                    image.len() <= 700_000
                        && STANDARD
                            .decode(image)
                            .is_ok_and(|bytes| bytes.starts_with(b"\x89PNG\r\n\x1a\n"))
                })
                .map(str::to_owned);
            Some(SpeakerIcon { id, icon })
        })
        .collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechRequest {
    text: String,
    style_id: u32,
    speed: f64,
    pitch: f64,
    intonation: f64,
    /// Edited VOICEVOX `accent_phrases`. When present, they replace the ones
    /// the engine infers from the text, so per-mora accent edits are honored.
    #[serde(default)]
    accent_phrases: Option<Value>,
}

/// Estimate spoken length (seconds) from an audio_query JSON, including mora
/// vowel/consonant lengths, inter-phrase pauses and the leading/trailing
/// silence, divided by speedScale. Used for the live width preview so the
/// estimate tracks real mora counts (kanji expand to several mora) instead of
/// a raw character count.
fn estimate_query_duration(query: &Value) -> f64 {
    let obj = match query.as_object() {
        Some(o) => o,
        None => return 0.0,
    };
    let number = |value: &Value, camel: &str, snake: &str| {
        value
            .get(camel)
            .or_else(|| value.get(snake))
            .and_then(Value::as_f64)
    };
    let mut total = 0.0_f64;
    let pre = number(query, "prePhonemeLength", "pre_phoneme_length").unwrap_or(0.0);
    let post = number(query, "postPhonemeLength", "post_phoneme_length").unwrap_or(0.0);
    total += pre + post;
    let add_mora = |mora: &Value, total: &mut f64| {
        if let Some(v) = number(mora, "vowelLength", "vowel_length") {
            *total += v;
        }
        if let Some(c) = number(mora, "consonantLength", "consonant_length") {
            *total += c;
        }
    };
    let phrases = obj
        .get("accentPhrases")
        .or_else(|| obj.get("accent_phrases"))
        .and_then(Value::as_array);
    if let Some(phrases) = phrases {
        for phrase in phrases {
            if let Some(moras) = phrase.get("moras").and_then(Value::as_array) {
                for mora in moras {
                    add_mora(mora, &mut total);
                }
            }
            if let Some(pause) = phrase.get("pauseMora").or_else(|| phrase.get("pause_mora")) {
                if !pause.is_null() {
                    add_mora(pause, &mut total);
                }
            }
        }
    }
    let speed = number(query, "speedScale", "speed_scale").unwrap_or(1.0);
    if speed > 0.0 {
        total / speed
    } else {
        total
    }
}

fn wav_duration(bytes: &[u8]) -> Option<f64> {
    if bytes.get(0..4)? != b"RIFF" || bytes.get(8..12)? != b"WAVE" {
        return None;
    }
    let mut offset = 12usize;
    let mut byte_rate = None;
    let mut data_size = None;
    while offset + 8 <= bytes.len() {
        let size = u32::from_le_bytes(bytes.get(offset + 4..offset + 8)?.try_into().ok()?) as usize;
        let start = offset + 8;
        let end = start.checked_add(size)?;
        if end > bytes.len() {
            return None;
        }
        match &bytes[offset..offset + 4] {
            b"fmt " if size >= 16 => {
                let format = u16::from_le_bytes(bytes[start..start + 2].try_into().ok()?);
                if format != 1 {
                    return None;
                }
                byte_rate = Some(u32::from_le_bytes(
                    bytes[start + 8..start + 12].try_into().ok()?,
                ));
            }
            b"data" => data_size = Some(size),
            _ => {}
        }
        offset = end.checked_add(size % 2)?;
    }
    let rate = byte_rate?;
    let size = data_size?;
    (rate > 0 && size > 0).then(|| size as f64 / rate as f64)
}

async fn synthesize(request: SpeechRequest) -> Result<(Vec<u8>, f64), String> {
    if request.text.trim().is_empty()
        || request.text.chars().count() > 2000
        || !(0.5..=2.0).contains(&request.speed)
        || !(-0.15..=0.15).contains(&request.pitch)
        || !(0.0..=2.0).contains(&request.intonation)
    {
        return Err("voicevox_invalid_input".into());
    }
    let http = client()?;
    let style = request.style_id.to_string();
    let mut query = response_json(
        http.post(format!("{BASE}/audio_query"))
            .query(&[("speaker", style.as_str()), ("text", request.text.as_str())]),
    )
    .await?;
    let object = query.as_object_mut().ok_or("voicevox_invalid_response")?;
    // Honor edited per-mora accent, when supplied, before applying the scalar
    // scales. The engine recomputes phoneme lengths from the given accent.
    if let Some(accent_phrases) = request.accent_phrases.clone() {
        if accent_phrases.is_array() {
            object.insert("accent_phrases".into(), accent_phrases);
        }
    }
    object.insert("speedScale".into(), request.speed.into());
    object.insert("pitchScale".into(), request.pitch.into());
    object.insert("intonationScale".into(), request.intonation.into());
    let wav = response_bytes(
        http.post(format!("{BASE}/synthesis"))
            .query(&[("speaker", style)])
            .json(&query),
    )
    .await?;
    let duration = wav_duration(&wav).ok_or("voicevox_invalid_wav")?;
    Ok((wav, duration))
}

#[derive(Serialize)]
pub struct AudioQueryResult {
    query: Value,
    duration: f64,
}

/// Run only VOICEVOX's `audio_query` (no synthesis) and return the full query
/// (including `accentPhrases` for the accent editor) plus an estimated spoken
/// length. Used for the live width correction and to seed the accent UI,
/// without paying for a full synthesis.
#[tauri::command]
pub async fn voicevox_audio_query(request: SpeechRequest) -> Result<AudioQueryResult, String> {
    if request.text.trim().is_empty()
        || request.text.chars().count() > 2000
        || !(0.5..=2.0).contains(&request.speed)
    {
        return Err("voicevox_invalid_input".into());
    }
    let http = client()?;
    let style = request.style_id.to_string();
    let mut query = response_json(
        http.post(format!("{BASE}/audio_query"))
            .query(&[("speaker", style.as_str()), ("text", request.text.as_str())]),
    )
    .await?;
    if let Some(object) = query.as_object_mut() {
        object.insert("speedScale".into(), request.speed.into());
    }
    let duration = estimate_query_duration(&query);
    Ok(AudioQueryResult { query, duration })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KanaRequest {
    /// AquesTalk-style katakana for ONE phrase, e.g. "キョウワ'". The engine
    /// parses the reading and accent and returns a single accent phrase.
    kana: String,
    style_id: u32,
}

/// Rebuild one accent phrase from edited katakana. VOICEVOX's `/accent_phrases`
/// with `is_kana=true` re-derives the moras (consonant/vowel/length) and accent
/// from the reading, so a wrong reading can be fixed by editing the kana rather
/// than hand-assembling moras. Returns the phrases array the engine produced.
#[tauri::command]
pub async fn voicevox_kana_phrases(request: KanaRequest) -> Result<Value, String> {
    if request.kana.trim().is_empty() || request.kana.chars().count() > 300 {
        return Err("voicevox_invalid_input".into());
    }
    let http = client()?;
    let style = request.style_id.to_string();
    let phrases = response_json(
        http.post(format!("{BASE}/accent_phrases"))
            .query(&[
                ("speaker", style.as_str()),
                ("text", request.kana.as_str()),
                ("is_kana", "true"),
            ]),
    )
    .await?;
    Ok(phrases)
}

#[tauri::command]
pub async fn voicevox_preview(request: SpeechRequest) -> Result<String, String> {
    let (wav, _) = synthesize(request).await?;
    Ok(STANDARD.encode(wav))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechResult {
    id: String,
    path: String,
    duration: f64,
    size: usize,
}

#[tauri::command]
pub async fn voicevox_generate(
    app: AppHandle,
    request: SpeechRequest,
) -> Result<SpeechResult, String> {
    let (wav, duration) = synthesize(request).await?;
    let directory = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "voicevox_save_failed")?
        .join("voicevox");
    let id = uuid::Uuid::new_v4().to_string();
    let path = directory.join(format!("{id}.wav"));
    let temporary = directory.join(format!("{id}.tmp"));
    let size = wav.len();
    std::fs::create_dir_all(&directory).map_err(|_| "voicevox_save_failed")?;
    if std::fs::write(&temporary, wav)
        .and_then(|_| std::fs::rename(&temporary, &path))
        .is_err()
    {
        let _ = std::fs::remove_file(&temporary);
        return Err("voicevox_save_failed".into());
    }
    Ok(SpeechResult {
        id,
        path: path.to_string_lossy().into_owned(),
        duration,
        size,
    })
}

#[tauri::command]
pub fn voicevox_discard(app: AppHandle, id: String) -> Result<(), String> {
    let id = uuid::Uuid::parse_str(&id).map_err(|_| "voicevox_invalid_input")?;
    let path = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "voicevox_save_failed")?
        .join("voicevox")
        .join(format!("{id}.wav"));
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("voicevox_save_failed".into()),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GcResult {
    removed: usize,
    freed_bytes: u64,
}

/// Delete generated VOICEVOX WAVs that no live clip references.
///
/// `keep` is the set of audio ids (the uuid filename without extension) that
/// are still used by a clip. Any other `<uuid>.wav` in the voicevox directory
/// is removed. Files whose name is not a valid uuid are left untouched, and a
/// missing directory is treated as "nothing to collect".
#[tauri::command]
pub fn voicevox_gc(app: AppHandle, keep: Vec<String>) -> Result<GcResult, String> {
    let keep: std::collections::HashSet<String> = keep
        .iter()
        .filter_map(|id| uuid::Uuid::parse_str(id).ok())
        .map(|id| id.to_string())
        .collect();

    let directory = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "voicevox_save_failed")?
        .join("voicevox");

    let entries = match std::fs::read_dir(&directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(GcResult {
                removed: 0,
                freed_bytes: 0,
            });
        }
        Err(_) => return Err("voicevox_gc_failed".into()),
    };

    let mut removed = 0usize;
    let mut freed_bytes = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("wav") {
            continue;
        }
        let stem = match path.file_stem().and_then(|stem| stem.to_str()) {
            Some(stem) => stem,
            None => continue,
        };
        // Only touch files whose name is a uuid we could have generated, and
        // that no live clip still references.
        if uuid::Uuid::parse_str(stem).is_err() || keep.contains(stem) {
            continue;
        }
        let size = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
        if std::fs::remove_file(&path).is_ok() {
            removed += 1;
            freed_bytes += size;
        }
    }

    Ok(GcResult {
        removed,
        freed_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::{estimate_query_duration, wav_duration};
    use serde_json::json;

    #[test]
    fn estimates_duration_from_voicevox_snake_case_query_fields() {
        let query = json!({
            "accent_phrases": [{
                "moras": [
                    { "vowel_length": 0.3, "consonant_length": 0.1 },
                    { "vowel_length": 0.2, "consonant_length": null }
                ],
                "pause_mora": { "vowel_length": 0.4, "consonant_length": 0.05 }
            }],
            "speedScale": 2.0,
            "prePhonemeLength": 0.1,
            "postPhonemeLength": 0.2
        });

        assert!((estimate_query_duration(&query) - 0.675).abs() < 1e-9);
    }

    #[test]
    fn reads_pcm_duration_and_rejects_truncated_audio() {
        let mut wav = b"RIFF\x28\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x02\x00\x00\x00\x04\x00\x00\x00\x02\x00\x10\x00data\x04\x00\x00\x00".to_vec();
        wav.extend_from_slice(&[0; 4]);
        assert_eq!(wav_duration(&wav), Some(1.0));
        wav.pop();
        assert_eq!(wav_duration(&wav), None);
    }
}
