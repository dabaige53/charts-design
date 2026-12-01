use super::*;

// @wu-test type=boundary | scope=operator commands | protects=malformed maintenance arguments initiate storage or network operations
#[test]
fn invalid_maintenance_arguments_fail_before_side_effects() {
    for args in [
        vec!["cleanup", "extra"],
        vec!["cleanup-server", "extra"],
        vec!["migrate-cos"],
        vec!["healthcheck", "--wait-seconds", "NaN"],
    ] {
        let args: Vec<_> = args.into_iter().map(String::from).collect();
        assert_eq!(run(&args).unwrap().unwrap_err().code, "INVALID_ARGUMENT");
    }
    assert!(run(&["dashboard_get".into()]).is_none());
}
