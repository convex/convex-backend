use std::{
    fmt::Formatter,
    str::FromStr,
};

use common::types::{
    ModuleEnvironment,
    ObjectKey,
};
use errors::ErrorMetadata;
use humansize::{
    FormatSize,
    BINARY,
};
use serde::{
    Deserialize,
    Serialize,
};
use serde_bytes::ByteBuf;
use value::{
    codegen_convex_serialization,
    heap_size::HeapSize,
    id_v6::DeveloperDocumentId,
    sha256::Sha256Digest,
};

use crate::external_packages::types::ExternalDepsPackageId;

/// Memory sizes, in MB, that a deployment may set for its Node actions. Each
/// size must be a valid AWS Lambda memory size.
pub const NODE_MEMORY_MB_OPTIONS: [u32; 2] = [512, 2048];

/// Rejects a `node.defaultMemoryMb` from `convex.json` that isn't a size we
/// offer.
pub fn check_node_default_memory_mb_for_push(memory_mb: u32) -> anyhow::Result<()> {
    anyhow::ensure!(
        NODE_MEMORY_MB_OPTIONS.contains(&memory_mb),
        ErrorMetadata::bad_request(
            "InvalidNodeMemory",
            format!(
                "node.defaultMemoryMb must be one of {} (got {memory_mb}).",
                NODE_MEMORY_MB_OPTIONS.map(|mb| mb.to_string()).join(", ")
            ),
        )
    );
    Ok(())
}

/// Rejects a `node.defaultMemoryMb` that this backend's Node executor can't
/// run.
pub fn check_node_default_memory_mb_supported(
    memory_mb: u32,
    supported_memory_mb: &[u32],
) -> anyhow::Result<()> {
    anyhow::ensure!(
        supported_memory_mb.contains(&memory_mb),
        ErrorMetadata::bad_request(
            "NodeMemoryNotAvailable",
            format!(
                "node.defaultMemoryMb {memory_mb} is not supported by this backend. It supports \
                 {}.",
                supported_memory_mb
                    .iter()
                    .map(|mb| mb.to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        )
    );
    Ok(())
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum NodeVersion {
    /// Node 18 is deprecated in AWS, so customers with it set will
    /// no longer be able to update their static lambdas. This is okay because
    /// users can update their Node version to unblock themselves. New pushes
    /// with Node 18 are rejected by [`NodeVersion::check_supported_for_push`].
    V18x,
    /// Node 20 is end-of-life. Existing source packages keep running on it,
    /// but new pushes with Node 20 are rejected by
    /// [`NodeVersion::check_supported_for_push`].
    V20x,
    V22x,
    V24x,
    V26x,
}

impl NodeVersion {
    /// Rejects end-of-life versions so that new code can't be pushed with
    /// them. Versions stay parseable so existing source packages still load.
    pub fn check_supported_for_push(self) -> anyhow::Result<()> {
        match self {
            NodeVersion::V18x | NodeVersion::V20x => {
                let version = String::from(self);
                anyhow::bail!(ErrorMetadata::bad_request(
                    "NodeVersionNotSupported",
                    format!(
                        "Node {version} is no longer supported. Upgrade to a newer Node version \
                         (https://docs.convex.dev/config/convex.json#configuring-the-nodejs-version)."
                    )
                ));
            },
            NodeVersion::V22x | NodeVersion::V24x | NodeVersion::V26x => Ok(()),
        }
    }
}

impl FromStr for NodeVersion {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "18" => Ok(NodeVersion::V18x),
            "20" => Ok(NodeVersion::V20x),
            "22" => Ok(NodeVersion::V22x),
            "24" => Ok(NodeVersion::V24x),
            "26" => Ok(NodeVersion::V26x),
            _ => anyhow::bail!("Invalid node version: {value}"),
        }
    }
}

impl From<NodeVersion> for String {
    fn from(value: NodeVersion) -> String {
        match value {
            NodeVersion::V18x => "18".to_string(),
            NodeVersion::V20x => "20".to_string(),
            NodeVersion::V22x => "22".to_string(),
            NodeVersion::V24x => "24".to_string(),
            NodeVersion::V26x => "26".to_string(),
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NodeVersionDiff {
    pub previous_version: Option<NodeVersion>,
    pub next_version: Option<NodeVersion>,
}

#[derive(Serialize, Deserialize)]
pub struct SerializedNodeVersionDiff {
    pub previous_version: Option<String>,
    pub next_version: Option<String>,
}

impl TryFrom<NodeVersionDiff> for SerializedNodeVersionDiff {
    type Error = anyhow::Error;

    fn try_from(value: NodeVersionDiff) -> anyhow::Result<Self> {
        Ok(SerializedNodeVersionDiff {
            previous_version: value.previous_version.map(String::from),
            next_version: value.next_version.map(String::from),
        })
    }
}

impl TryFrom<SerializedNodeVersionDiff> for NodeVersionDiff {
    type Error = anyhow::Error;

    fn try_from(value: SerializedNodeVersionDiff) -> anyhow::Result<Self> {
        Ok(NodeVersionDiff {
            previous_version: value.previous_version.map(|s| s.parse()).transpose()?,
            next_version: value.next_version.map(|s| s.parse()).transpose()?,
        })
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
/// Contains the metadata for a source package. Multiple [`SourcePackage`]
/// documents may be referenced in the modules table. [`ModuleMetadata`] that
/// reference old versions of [`SourcePackage`] are able to be read at all
/// subsequent versions of [`SourcePackage`].
pub struct SourcePackage {
    pub storage_key: ObjectKey,
    pub sha256: Sha256Digest,
    pub external_deps_package_id: Option<ExternalDepsPackageId>,
    pub package_size: PackageSize,
    pub node_version: Option<NodeVersion>,
    /// Memory size of the Lambda that runs this package's Node actions. `None`
    /// means the static Lambda's default size.
    ///
    /// TODO(andy): Store this in deployment-level config. It is a deployment
    /// setting and not part of the code, so `upload_package` should not
    /// take it.
    pub node_default_memory_mb: Option<u32>,
    pub environment: SourcePackageEnvironment,
}

/// Which of a push's modules a source package holds.
#[derive(Copy, Clone, Debug, Eq, PartialEq, strum::Display, strum::EnumString)]
#[strum(serialize_all = "snake_case")]
pub enum SourcePackageEnvironment {
    /// Every module of the push.
    Combined,
    /// The isolate modules, and any module whose environment is `Invalid`.
    Isolate,
    Node,
}

impl SourcePackageEnvironment {
    pub fn contains(&self, environment: ModuleEnvironment) -> bool {
        match (self, environment) {
            (Self::Combined, _) => true,
            (Self::Isolate, ModuleEnvironment::Isolate | ModuleEnvironment::Invalid) => true,
            (Self::Node, ModuleEnvironment::Node) => true,
            (Self::Isolate, ModuleEnvironment::Node)
            | (Self::Node, ModuleEnvironment::Isolate | ModuleEnvironment::Invalid) => false,
        }
    }
}

impl SourcePackage {
    pub fn metadata_matches(&self, other: &SourcePackage) -> bool {
        // We explicitly do not compare the sha256 because it also includes creation
        // time in the hash
        self.node_version == other.node_version
            && self.node_default_memory_mb == other.node_default_memory_mb
            && self.external_deps_package_id == other.external_deps_package_id
            && self.environment == other.environment
    }
}

/// The source packages uploaded for one component definition in a push.
///
/// Each package's `environment` matches its slot. `finish_push` checks this
/// when it parses the `start_push` response the CLI sends back.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PushSourcePackages<T = SourcePackage> {
    /// One package holds every module of the push.
    Combined(T),
    /// Each environment's modules have their own package. The isolate package
    /// exists even when it holds no modules, and the Node package is absent
    /// when the push has no Node modules.
    Split { isolate: T, node: Option<T> },
}

impl<T> PushSourcePackages<T> {
    /// Returns the package that holds the modules in `environment`.
    pub fn for_environment(&self, environment: ModuleEnvironment) -> Option<&T> {
        match (self, environment) {
            (Self::Combined(package), _) => Some(package),
            (Self::Split { node, .. }, ModuleEnvironment::Node) => node.as_ref(),
            (
                Self::Split { isolate, .. },
                ModuleEnvironment::Isolate | ModuleEnvironment::Invalid,
            ) => Some(isolate),
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = &T> {
        let (first, second) = match self {
            Self::Combined(package) => (package, None),
            Self::Split { isolate, node } => (isolate, node.as_ref()),
        };
        std::iter::once(first).chain(second)
    }
}

#[derive(Copy, Clone, Debug, Eq, PartialEq, Default)]
pub struct PackageSize {
    pub zipped_size_bytes: usize,
    pub unzipped_size_bytes: usize,
}

impl std::ops::Add for PackageSize {
    type Output = PackageSize;

    fn add(self, rhs: Self) -> Self::Output {
        Self {
            zipped_size_bytes: self.zipped_size_bytes + rhs.zipped_size_bytes,
            unzipped_size_bytes: self.unzipped_size_bytes + rhs.unzipped_size_bytes,
        }
    }
}

impl std::ops::AddAssign for PackageSize {
    fn add_assign(&mut self, rhs: Self) {
        self.zipped_size_bytes += rhs.zipped_size_bytes;
        self.unzipped_size_bytes += rhs.unzipped_size_bytes;
    }
}

impl std::fmt::Display for PackageSize {
    fn fmt(&self, f: &mut Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "(Zipped: {}, Unzipped, {})",
            self.zipped_size_bytes, self.unzipped_size_bytes
        )
    }
}

// Bounded by `MAX_FUNRUN_PUSH_MESSAGE_SIZE`
const MAX_ISOLATE_PACKAGE_SIZE: usize = 230_000_000;
// Bounded by Lambda's 250 MB deployment package limit.
const MAX_NODE_PACKAGE_SIZE: usize = 230_000_000;
// A combined package goes to both funrun and Lambda.
const MAX_COMBINED_PACKAGE_SIZE: usize = if MAX_ISOLATE_PACKAGE_SIZE < MAX_NODE_PACKAGE_SIZE {
    MAX_ISOLATE_PACKAGE_SIZE
} else {
    MAX_NODE_PACKAGE_SIZE
};

impl PackageSize {
    pub fn verify_size(&self, environment: SourcePackageEnvironment) -> anyhow::Result<()> {
        let (label, max_size) = match environment {
            SourcePackageEnvironment::Combined => ("Total module size", MAX_COMBINED_PACKAGE_SIZE),
            SourcePackageEnvironment::Isolate => {
                ("Total Convex runtime module size", MAX_ISOLATE_PACKAGE_SIZE)
            },
            SourcePackageEnvironment::Node => (
                "Total size of Node.js modules and external packages",
                MAX_NODE_PACKAGE_SIZE,
            ),
        };
        if self.unzipped_size_bytes >= max_size {
            anyhow::bail!(ErrorMetadata::bad_request(
                "ModulesTooLarge",
                format!(
                    "{label} exceeded the maximum ({} > maximum size {}). See \
                     https://docs.convex.dev/functions/bundling#code-size-limits to debug.",
                    self.unzipped_size_bytes.format_size(BINARY),
                    max_size.format_size(BINARY)
                ),
            ),);
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerializedPackageSize {
    zipped_size_bytes: i64,
    unzipped_size_bytes: i64,
}

impl TryFrom<SerializedPackageSize> for PackageSize {
    type Error = anyhow::Error;

    fn try_from(value: SerializedPackageSize) -> Result<Self, Self::Error> {
        let zipped_size_bytes: usize = value.zipped_size_bytes.try_into()?;
        let unzipped_size_bytes: usize = value.unzipped_size_bytes.try_into()?;
        Ok(PackageSize {
            zipped_size_bytes,
            unzipped_size_bytes,
        })
    }
}

impl TryFrom<PackageSize> for SerializedPackageSize {
    type Error = anyhow::Error;

    fn try_from(value: PackageSize) -> Result<Self, Self::Error> {
        Ok(SerializedPackageSize {
            zipped_size_bytes: value.zipped_size_bytes.try_into()?,
            unzipped_size_bytes: value.unzipped_size_bytes.try_into()?,
        })
    }
}

codegen_convex_serialization!(PackageSize, SerializedPackageSize);

#[derive(Debug, Clone, PartialEq, Eq, Copy, PartialOrd, Ord, Hash)]
pub struct SourcePackageId(DeveloperDocumentId);

impl HeapSize for SourcePackageId {
    fn heap_size(&self) -> usize {
        self.0.heap_size()
    }
}

impl From<DeveloperDocumentId> for SourcePackageId {
    fn from(id: DeveloperDocumentId) -> Self {
        Self(id)
    }
}

impl From<SourcePackageId> for String {
    fn from(value: SourcePackageId) -> Self {
        let id: DeveloperDocumentId = value.into();
        id.into()
    }
}
impl TryFrom<String> for SourcePackageId {
    type Error = anyhow::Error;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let id = DeveloperDocumentId::decode(&value)?;
        Ok(SourcePackageId(id))
    }
}

impl From<SourcePackageId> for DeveloperDocumentId {
    fn from(id: SourcePackageId) -> DeveloperDocumentId {
        id.0
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerializedSourcePackage {
    storage_key: String,
    sha256: ByteBuf,
    external_package_id: Option<String>,
    package_size: Option<SerializedPackageSize>,
    node_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    node_default_memory_mb: Option<u32>,
    environment: Option<String>,
}

impl TryFrom<SourcePackage> for SerializedSourcePackage {
    type Error = anyhow::Error;

    fn try_from(value: SourcePackage) -> anyhow::Result<Self> {
        Ok(SerializedSourcePackage {
            storage_key: value.storage_key.into(),
            sha256: ByteBuf::from(value.sha256.to_vec()),
            external_package_id: value
                .external_deps_package_id
                .map(|id| DeveloperDocumentId::from(id).encode()),
            package_size: Some(value.package_size.try_into()?),
            node_version: value.node_version.map(String::from),
            node_default_memory_mb: value.node_default_memory_mb,
            environment: match value.environment {
                SourcePackageEnvironment::Combined => None,
                environment => Some(environment.to_string()),
            },
        })
    }
}
impl TryFrom<SerializedSourcePackage> for SourcePackage {
    type Error = anyhow::Error;

    fn try_from(value: SerializedSourcePackage) -> Result<Self, Self::Error> {
        let storage_key = value.storage_key.try_into()?;
        let sha256 = value.sha256.into_vec().try_into()?;
        let external_package_id = match value.external_package_id {
            None => None,
            Some(s) => Some(DeveloperDocumentId::decode(&s)?.into()),
        };
        let package_size: PackageSize = match value.package_size {
            Some(o) => o.try_into()?,
            // Just use default for old source packages
            None => PackageSize::default(),
        };
        let node_version = match value.node_version {
            None => None,
            Some(s) => Some(s.parse()?),
        };
        let environment = match value.environment {
            None => SourcePackageEnvironment::Combined,
            Some(s) => s.parse()?,
        };
        Ok(Self {
            storage_key,
            sha256,
            external_deps_package_id: external_package_id,
            package_size,
            node_version,
            node_default_memory_mb: value.node_default_memory_mb,
            environment,
        })
    }
}

codegen_convex_serialization!(SourcePackage, SerializedSourcePackage);
