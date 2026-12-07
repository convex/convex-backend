use std::{
    borrow::Cow,
    str::FromStr,
    sync::LazyLock,
};

use anyhow::Context;
use errors::ErrorMetadata;
use openidconnect::IssuerUrl;
use regex::Regex;
use serde::{
    Deserialize,
    Serialize,
};
use url::Url;

use crate::knobs::CUSTOM_JWT_ML_DSA;

#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub enum AuthInfo {
    Oidc {
        /// Tokens issued by the auth provider must have this application ID in
        /// their audiences.
        application_id: String,
        /// The domain of the OIDC auth provider.
        domain: IssuerUrl,
    },
    CustomJwt {
        /// Tokens issued by the auth provider must have this application ID in
        /// their audiences.
        application_id: Option<String>,
        /// The issuer of the JWT auth provider (e.g. `https://auth.example.com`)
        issuer: IssuerUrl,
        /// The URL to fetch the JWKS (e.g. `https://auth.example.com/.well-known/jwks.json`)
        jwks: String,
        /// The algorithm used to sign the JWT tokens: RS256, ES256, or an
        /// ML-DSA algorithm where [`CUSTOM_JWT_ML_DSA`] allows it.
        algorithm: SignatureAlgorithm,
    },
}

impl AuthInfo {
    /// The ML-DSA algorithm of a `customJwt` provider, if it uses one.
    fn ml_dsa_algorithm(&self) -> Option<SignatureAlgorithm> {
        match self {
            AuthInfo::CustomJwt { algorithm, .. } if algorithm.is_ml_dsa() => Some(*algorithm),
            AuthInfo::Oidc { .. } | AuthInfo::CustomJwt { .. } => None,
        }
    }

    pub fn domain(&self) -> &IssuerUrl {
        match self {
            AuthInfo::Oidc { domain, .. } => domain,
            AuthInfo::CustomJwt { issuer, .. } => issuer,
        }
    }

    pub fn matches_token(&self, audiences: &[String], issuer: &str) -> bool {
        let (application_id, domain) = match self {
            AuthInfo::Oidc {
                application_id,
                domain,
            } => (Some(application_id), domain),
            AuthInfo::CustomJwt {
                application_id,
                issuer,
                ..
            } => (application_id.as_ref(), issuer),
        };
        if let Some(application_id) = application_id
            && !audiences.contains(application_id)
        {
            return false;
        }

        // Some JWTs (from https://www.dynamic.xyz at least) don't include https:// in
        // the `iss` field of the JWT. Since we automatically add this for the
        // auth.config.ts `issuer` property let's add it to the JWT `iss` field as well.
        let issuer_with_protocol =
            if issuer.starts_with("https://") || issuer.starts_with("http://") {
                issuer.to_string()
            } else {
                format!("https://{issuer}")
            };

        // Some authentication providers (Auth0, lookin' at you) tell developers that
        // their identity domain doesn't have a trailing slash, but the OIDC tokens do
        // have one in the `issuer` field. This is consistent with what the OIDC
        // Discovery response will contain, but the value entered in the instance config
        // may or may not have the slash.
        domain.trim_end_matches('/') == issuer_with_protocol.trim_end_matches('/')
    }
}

#[derive(Debug, Copy, Clone, Eq, PartialEq, Serialize, Deserialize, Ord, PartialOrd)]
pub enum SignatureAlgorithm {
    RS256,
    ES256,
    /// ML-DSA, under the `alg` names RFC 9964 registers for JOSE.
    #[serde(rename = "ML-DSA-44")]
    MlDsa44,
    #[serde(rename = "ML-DSA-65")]
    MlDsa65,
    #[serde(rename = "ML-DSA-87")]
    MlDsa87,
}

impl SignatureAlgorithm {
    /// The JOSE `alg` name, as it appears in a token's header and in
    /// `auth.config.ts`.
    pub fn as_str(self) -> &'static str {
        match self {
            SignatureAlgorithm::RS256 => "RS256",
            SignatureAlgorithm::ES256 => "ES256",
            SignatureAlgorithm::MlDsa44 => "ML-DSA-44",
            SignatureAlgorithm::MlDsa65 => "ML-DSA-65",
            SignatureAlgorithm::MlDsa87 => "ML-DSA-87",
        }
    }

    pub fn is_ml_dsa(self) -> bool {
        match self {
            SignatureAlgorithm::RS256 | SignatureAlgorithm::ES256 => false,
            SignatureAlgorithm::MlDsa44
            | SignatureAlgorithm::MlDsa65
            | SignatureAlgorithm::MlDsa87 => true,
        }
    }
}

impl From<SignatureAlgorithm> for String {
    fn from(algorithm: SignatureAlgorithm) -> Self {
        serde_json::to_string(&algorithm)
            .expect("Failed to serialize SignatureAlgorithm to a string")
    }
}

impl FromStr for SignatureAlgorithm {
    type Err = anyhow::Error;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        serde_json::from_str(s).with_context(|| {
            ErrorMetadata::bad_request(
                "InvalidSignatureAlgorithm",
                format!(
                    "Invalid signature algorithm (only RS256, ES256, ML-DSA-44, ML-DSA-65 and \
                     ML-DSA-87 are supported): {s}"
                ),
            )
        })
    }
}

// Keep in sync with `AuthProvider` in
// `npm-packages/convex/src/server/authentication.ts`
#[derive(Debug, Clone, Eq, PartialEq, Serialize, Deserialize, Ord, PartialOrd)]
#[serde(tag = "type")]
pub enum SerializedAuthInfo {
    #[serde(rename = "customJwt")]
    CustomJwt {
        #[serde(rename = "applicationID")]
        application_id: Option<String>,
        issuer: String,
        jwks: String,
        algorithm: SignatureAlgorithm,
    },
    #[serde(untagged)]
    Oidc {
        #[serde(rename = "applicationID")]
        application_id: String,
        domain: String,
    },
}

impl TryFrom<AuthInfo> for SerializedAuthInfo {
    type Error = anyhow::Error;

    fn try_from(auth_info: AuthInfo) -> Result<Self, Self::Error> {
        let result = match auth_info {
            AuthInfo::Oidc {
                application_id,
                domain,
            } => SerializedAuthInfo::Oidc {
                application_id,
                domain: domain.to_string(),
            },
            AuthInfo::CustomJwt {
                application_id,
                issuer,
                jwks,
                algorithm,
            } => SerializedAuthInfo::CustomJwt {
                application_id,
                issuer: issuer.to_string(),
                jwks,
                algorithm,
            },
        };
        Ok(result)
    }
}

impl TryFrom<SerializedAuthInfo> for AuthInfo {
    type Error = anyhow::Error;

    fn try_from(serialized_auth_info: SerializedAuthInfo) -> Result<Self, Self::Error> {
        let result = match serialized_auth_info {
            SerializedAuthInfo::Oidc {
                application_id,
                domain,
            } => {
                let domain = deserialize_issuer_url(domain)?;
                Self::Oidc {
                    application_id,
                    domain,
                }
            },
            SerializedAuthInfo::CustomJwt {
                application_id,
                issuer,
                jwks,
                algorithm,
            } => {
                let issuer = deserialize_issuer_url(issuer)?;
                Self::CustomJwt {
                    application_id,
                    issuer,
                    jwks,
                    algorithm,
                }
            },
        };
        Ok(result)
    }
}

/// Refuses a set of providers that would give a deployment an ML-DSA
/// `customJwt` algorithm it does not already use, unless the
/// [`CUSTOM_JWT_ML_DSA`] knob is on.
///
/// `stored` is what the deployment has and `new` is what it is about to
/// store. This runs wherever providers are stored, so it covers a push and
/// also the re-evaluation of `auth.config.ts` after an environment variable
/// or the canonical URL changes.
///
/// It compares algorithms, not whole providers. A re-evaluation often changes
/// a provider's issuer or key set URL, and a deployment that already uses an
/// ML-DSA algorithm must still be able to do that with the knob off. So the
/// knob being off never stops a deployment from changing providers it has;
/// it only stops one from starting to use an ML-DSA algorithm.
pub fn refuse_new_ml_dsa_algorithms<'a>(
    stored: impl IntoIterator<Item = &'a AuthInfo>,
    new: impl IntoIterator<Item = &'a AuthInfo>,
) -> anyhow::Result<()> {
    refuse_new_ml_dsa_algorithms_unless(*CUSTOM_JWT_ML_DSA, stored, new)
}

/// [`refuse_new_ml_dsa_algorithms`] for a given setting of the knob, so tests
/// can cover both.
#[cfg(any(test, feature = "testing"))]
pub fn refuse_new_ml_dsa_algorithms_with_knob<'a>(
    ml_dsa_enabled: bool,
    stored: impl IntoIterator<Item = &'a AuthInfo>,
    new: impl IntoIterator<Item = &'a AuthInfo>,
) -> anyhow::Result<()> {
    refuse_new_ml_dsa_algorithms_unless(ml_dsa_enabled, stored, new)
}

fn refuse_new_ml_dsa_algorithms_unless<'a>(
    ml_dsa_enabled: bool,
    stored: impl IntoIterator<Item = &'a AuthInfo>,
    new: impl IntoIterator<Item = &'a AuthInfo>,
) -> anyhow::Result<()> {
    if ml_dsa_enabled {
        return Ok(());
    }
    let already_used: Vec<SignatureAlgorithm> = stored
        .into_iter()
        .filter_map(AuthInfo::ml_dsa_algorithm)
        .collect();
    for algorithm in new.into_iter().filter_map(AuthInfo::ml_dsa_algorithm) {
        if !already_used.contains(&algorithm) {
            anyhow::bail!(ErrorMetadata::bad_request(
                "MlDsaNotEnabled",
                format!(
                    "This backend does not accept {} customJwt providers yet.",
                    algorithm.as_str()
                ),
            ));
        }
    }
    Ok(())
}

static PROTOCOL_REGEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\w+://").unwrap());

fn invalid_provider_domain_url(msg: impl Into<Cow<'static, str>>) -> ErrorMetadata {
    ErrorMetadata::bad_request("InvalidProviderDomainUrl", msg)
}

fn deserialize_issuer_url(original_url: String) -> anyhow::Result<IssuerUrl> {
    if original_url.starts_with("\"") {
        anyhow::bail!(invalid_provider_domain_url(format!(
            "Invalid provider domain URL \"{original_url}\": starts with a double quote (\")"
        )));
    }
    let (had_scheme, url) = if PROTOCOL_REGEX.is_match(&original_url) {
        (true, original_url.clone())
    } else {
        (false, format!("https://{original_url}"))
    };
    let parsed_url = Url::parse(&url).map_err(|e| {
        invalid_provider_domain_url(format!(
            "Invalid provider domain URL \"{original_url}\": {e}"
        ))
    })?;
    if !["http", "https"].contains(&parsed_url.scheme()) {
        anyhow::bail!(invalid_provider_domain_url(format!(
            "Invalid provider domain URL \"{original_url}\": scheme should be http or https"
        )));
    }
    // Check if the input really looks like a URL,
    // to catch mistakes (e.g. putting random tokens in the domain field)
    if !had_scheme && !parsed_url.host_str().is_some_and(ends_with_tld) {
        anyhow::bail!(invalid_provider_domain_url(format!(
            "Invalid provider domain URL \"{original_url}\": Does not look like a URL (must have \
             a scheme or end with a top-level domain)"
        )));
    }

    // This re-parses the URL but we assume it will not fail at this point
    Ok(IssuerUrl::new(url)?)
}

fn ends_with_tld(host: &str) -> bool {
    if host == "localhost" {
        return true;
    }
    let Some((_, maybe_tld)) = host.rsplit_once('.') else {
        return false;
    };
    tld::exist(maybe_tld)
}

impl AuthInfo {
}

#[derive(Debug)]
pub struct AuthConfig {
    pub providers: Vec<AuthInfo>,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize, Deserialize, Ord, PartialOrd)]
#[serde(rename_all = "camelCase")]
pub struct SerializedAuthConfig {
    pub providers: Vec<SerializedAuthInfo>,
}

impl TryFrom<AuthConfig> for SerializedAuthConfig {
    type Error = anyhow::Error;

    fn try_from(auth_config: AuthConfig) -> Result<Self, Self::Error> {
        Ok(Self {
            providers: auth_config
                .providers
                .into_iter()
                .map(SerializedAuthInfo::try_from)
                .collect::<Result<Vec<_>, _>>()?,
        })
    }
}

impl TryFrom<SerializedAuthConfig> for AuthConfig {
    type Error = anyhow::Error;

    fn try_from(serialized_auth_config: SerializedAuthConfig) -> Result<Self, Self::Error> {
        Ok(Self {
            providers: serialized_auth_config
                .providers
                .into_iter()
                .map(AuthInfo::try_from)
                .collect::<Result<Vec<_>, _>>()?,
        })
    }
}
