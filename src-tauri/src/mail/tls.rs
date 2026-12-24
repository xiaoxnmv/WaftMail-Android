use std::error::Error;
use std::sync::{Arc, OnceLock};
#[cfg(not(target_os = "android"))]
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_rustls::TlsConnector;

#[cfg(test)]
mod tests;
#[cfg(windows)]
mod windows;

static CLIENT_CONFIG: OnceLock<Result<Arc<rustls::ClientConfig>, String>> = OnceLock::new();

fn build_client_config() -> Result<Arc<rustls::ClientConfig>, String> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("初始化 TLS 协议版本失败: {e}"))?;

    #[cfg(windows)]
    let config = {
        let verifier = rustls_platform_verifier::Verifier::new(provider)
            .map_err(|e| format!("初始化 Windows 邮件证书校验失败: {e}"))?;
        config
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(windows::MailVerifier(verifier)))
    };
    #[cfg(not(windows))]
    let config = {
        let mut root_store = rustls::RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        config.with_root_certificates(root_store)
    };

    Ok(Arc::new(config.with_no_client_auth()))
}

pub(crate) fn connector() -> Result<TlsConnector, String> {
    let config = CLIENT_CONFIG
        .get_or_init(build_client_config)
        .as_ref()
        .map_err(Clone::clone)?;
    Ok(TlsConnector::from(Arc::clone(config)))
}

/// rustls offers only ECDHE key exchange. Some providers (sina.com) offer only DHE suites
/// and abort the handshake; the platform TLS stack still negotiates with them.
pub(crate) fn needs_platform_tls(error: &std::io::Error) -> bool {
    use rustls::AlertDescription;
    matches!(
        error
            .get_ref()
            .and_then(|e| e.downcast_ref::<rustls::Error>()),
        Some(
            rustls::Error::PeerIncompatible(_)
                | rustls::Error::AlertReceived(
                    AlertDescription::HandshakeFailure
                        | AlertDescription::ProtocolVersion
                        | AlertDescription::InsufficientSecurity
                )
        )
    )
}

#[cfg(not(target_os = "android"))]
pub(crate) async fn connect_platform<S>(
    host: &str,
    stream: S,
) -> Result<tokio_native_tls::TlsStream<S>, String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let connector = tokio_native_tls::native_tls::TlsConnector::builder()
        .min_protocol_version(Some(tokio_native_tls::native_tls::Protocol::Tlsv12))
        .build()
        .map_err(|e| format!("初始化系统 TLS 失败: {e}"))?;
    tokio_native_tls::TlsConnector::from(connector)
        .connect(host, stream)
        .await
        .map_err(|e| e.to_string())
}

pub(crate) fn connection_error(
    protocol: &str,
    stage: &str,
    error: &(dyn Error + 'static),
) -> String {
    certificate_message(protocol, error).unwrap_or_else(|| format!("{protocol} {stage}: {error}"))
}

pub(crate) fn certificate_message(
    protocol: &str,
    mut error: &(dyn Error + 'static),
) -> Option<String> {
    if !cfg!(windows) {
        return None;
    }
    loop {
        if matches!(
            error.downcast_ref::<rustls::Error>(),
            Some(rustls::Error::InvalidCertificate(_))
        ) {
            return Some(format!(
                "无法验证 {protocol} 服务器的证书。请检查网络或联系邮箱管理员。"
            ));
        }
        error = match error.downcast_ref::<std::io::Error>() {
            Some(io) => io.get_ref()?,
            None => error.source()?,
        };
    }
}
