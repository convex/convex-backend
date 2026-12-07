pub mod definition;
pub mod handles;

use std::collections::BTreeMap;

use serde::{
    Deserialize,
    Serialize,
};
use value::{
    codegen_convex_serialization,
    identifier::Identifier,
    DeveloperDocumentId,
};

pub use self::definition::{
    EnvBinding,
    ResolvedEnvBinding,
    SerializedEnvBinding,
    SerializedResolvedEnvBinding,
};
use crate::components::{
    ComponentName,
    SerializedResource,
};

#[derive(Debug, Clone, Eq, PartialEq)]
pub struct ComponentMetadata {
    pub definition_id: DeveloperDocumentId,
    pub component_type: ComponentType,
    pub state: ComponentState,
    /// The HTTP path prefix under which this component's HTTP routes are
    /// served. Populated from `CheckedComponent::http_prefix` during deploy.
    /// `None` if the component has no HTTP prefix assignment.
    pub http_prefix: Option<String>,
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub enum ComponentState {
    /// The component is mounted and can be used.
    Active,
    /// The component is unmounted. Component functions are not available, and
    /// tables in the component are read-only.
    Unmounted,
}

impl ComponentMetadata {
    pub fn parent_and_name(&self) -> Option<(DeveloperDocumentId, ComponentName)> {
        match &self.component_type {
            ComponentType::App => None,
            ComponentType::ChildComponent { parent, name, .. } => Some((*parent, name.clone())),
        }
    }
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub enum ComponentType {
    App,
    ChildComponent {
        parent: DeveloperDocumentId,
        name: ComponentName,
        env: BTreeMap<Identifier, ResolvedEnvBinding>,
    },
}

impl ComponentType {
    pub fn is_root(&self) -> bool {
        matches!(self, ComponentType::App)
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerializedComponentMetadata {
    pub definition_id: String,
    pub parent: Option<String>,
    pub name: Option<String>,
    /// Always empty for a child component and absent for the app. Backends
    /// that predate the removal of component arguments refuse to load a
    /// child component without it, so it stays on the document.
    // TODO(renee): remove once https://github.com/convex/convex/pull/59885 has been deployed and is stable
    #[serde(default)]
    pub args: Option<Vec<(String, SerializedResource)>>,
    #[serde(default)]
    pub env: Option<Vec<(String, SerializedResolvedEnvBinding)>>,
    pub state: Option<String>,
    pub http_prefix: Option<String>,
}

impl TryFrom<ComponentMetadata> for SerializedComponentMetadata {
    type Error = anyhow::Error;

    fn try_from(m: ComponentMetadata) -> anyhow::Result<Self> {
        let (parent, name, args, env) = match m.component_type {
            ComponentType::App => (None, None, None, None),
            ComponentType::ChildComponent { parent, name, env } => (
                Some(parent.to_string()),
                Some(name.to_string()),
                Some(Vec::new()),
                Some(
                    env.into_iter()
                        .map(|(k, v)| anyhow::Ok((k.to_string(), v.try_into()?)))
                        .try_collect()?,
                ),
            ),
        };
        let state = match m.state {
            ComponentState::Active => "active",
            ComponentState::Unmounted => "unmounted",
        };
        Ok(Self {
            definition_id: m.definition_id.to_string(),
            parent,
            name,
            args,
            env,
            state: Some(state.to_string()),
            http_prefix: m.http_prefix,
        })
    }
}

impl TryFrom<SerializedComponentMetadata> for ComponentMetadata {
    type Error = anyhow::Error;

    fn try_from(m: SerializedComponentMetadata) -> anyhow::Result<Self> {
        let component_type = match (m.parent, m.name) {
            (None, None) => ComponentType::App,
            (Some(parent), Some(name)) => ComponentType::ChildComponent {
                parent: parent.parse()?,
                name: name.parse()?,
                env: m
                    .env
                    .unwrap_or_default()
                    .into_iter()
                    .map(|(k, v)| Ok((k.parse()?, v.try_into()?)))
                    .collect::<anyhow::Result<_>>()?,
            },
            _ => anyhow::bail!("Invalid component type"),
        };
        let state = match m.state.as_deref() {
            None | Some("active") => ComponentState::Active,
            Some("unmounted") => ComponentState::Unmounted,
            Some(invalid_state) => anyhow::bail!("Invalid component state: {invalid_state}"),
        };
        Ok(Self {
            definition_id: m.definition_id.parse()?,
            component_type,
            state,
            http_prefix: m.http_prefix,
        })
    }
}

codegen_convex_serialization!(ComponentMetadata, SerializedComponentMetadata);
