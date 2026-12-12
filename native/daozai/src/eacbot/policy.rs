use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimePolicy {
    pub hosted: bool,
    pub fixture: bool,
    pub data_dir: Option<PathBuf>,
    pub profile_id: Option<String>,
    pub allow_updates: bool,
    pub allow_plugin_notice: bool,
    pub allow_mcp: bool,
    pub allow_credentials: bool,
    pub allow_autostart: bool,
    pub allow_self_restart: bool,
    pub allow_system_scan: bool,
    pub allow_network: bool,
    pub identity_prefix: String,
}

impl RuntimePolicy {
    pub fn hosted(profile_id: impl Into<String>, data_dir: impl AsRef<Path>) -> Result<Self, &'static str> {
        let profile_id = profile_id.into();
        if profile_id.is_empty() || profile_id.len() > 100 || !profile_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte)) { return Err("Hosted profile identity is invalid."); }
        let data_dir = data_dir.as_ref();
        if !data_dir.is_absolute() || data_dir.components().any(|part| matches!(part, Component::ParentDir)) || data_dir.as_os_str().to_string_lossy().contains('\0') { return Err("Hosted data directory must be an absolute profile directory."); }
        let mut policy = Self::standalone();
        policy.hosted = true; policy.data_dir = Some(data_dir.to_owned()); policy.profile_id = Some(profile_id.clone());
        policy.allow_updates = false; policy.allow_plugin_notice = false; policy.allow_mcp = false;
        policy.allow_autostart = false; policy.allow_self_restart = false;
        policy.identity_prefix = format!("EACBot.Daozai.{profile_id}");
        Ok(policy)
    }

    pub fn standalone() -> Self {
        Self { hosted: false, fixture: false, data_dir: None, profile_id: None, allow_updates: true,
            allow_plugin_notice: true, allow_mcp: true, allow_credentials: false, allow_autostart: true,
            allow_self_restart: true, allow_system_scan: true, allow_network: true, identity_prefix: "Daozai.Standalone".into() }
    }

    pub fn fixture() -> Self {
        Self { fixture: true, allow_updates: false, allow_plugin_notice: false, allow_mcp: false,
            allow_autostart: false, allow_self_restart: false, allow_system_scan: false, allow_network: false,
            identity_prefix: "EACBot.Daozai.Fixture".into(), ..Self::standalone() }
    }

    pub fn single_instance_name(&self) -> String { format!("Local\\{}.Instance", self.identity_prefix) }
    pub fn tray_class(&self) -> String { format!("{}.Tray", self.identity_prefix) }
    pub fn credential_service_prefix(&self) -> String { format!("{}.Credentials", self.identity_prefix) }
    pub fn update_cache_policy(&self) -> Option<PathBuf> { if self.allow_updates { self.data_dir.as_ref().map(|directory| directory.join("updates")) } else { None } }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hosted_requires_an_explicit_absolute_profile() {
        assert!(RuntimePolicy::hosted("profile", "relative").is_err());
        assert!(RuntimePolicy::hosted("../profile", std::env::temp_dir()).is_err());
        let policy = RuntimePolicy::hosted("profile-1", std::env::temp_dir().join("eacbot-fixture-policy")).unwrap();
        assert!(!policy.allow_updates && !policy.allow_mcp && !policy.allow_credentials && !policy.allow_autostart);
        assert!(policy.single_instance_name().contains("profile-1")); assert!(policy.update_cache_policy().is_none());
        let fixture = RuntimePolicy::fixture(); assert!(!fixture.allow_network && !fixture.allow_system_scan);
    }
}
