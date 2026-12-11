use super::types::{
    EnvVarVisibility,
    EnvironmentVariable,
};

/// The visibility to give a variable whose visibility nobody chose, or
/// `None` to leave it undecided for a person to settle.
///
/// TODO: the rules are still to be specified. Until they are, every variable
/// stays undecided.
pub fn detect_visibility(_variable: &EnvironmentVariable) -> Option<EnvVarVisibility> {
    None
}
