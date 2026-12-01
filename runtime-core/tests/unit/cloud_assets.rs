use super::*;

// @wu-test type=boundary | scope=cloud asset file metadata | protects=unregistered or malformed file details reach the storage read before their original error
#[test]
fn registered_file_requires_entry_prefix_and_size() {
    let mut object = json!({"descriptor":{"files":{}}});
    let error = CloudAssets::registered_file(&object, "object").unwrap_err();
    assert_eq!(error.code, "NOT_FOUND");
    assert_eq!(error.message, "Object file is not registered");

    object["descriptor"]["files"]["object"] = json!({});
    let error = CloudAssets::registered_file(&object, "object").unwrap_err();
    assert_eq!(error.code, "DATA_CONFLICT");
    assert_eq!(error.message, "Object prefix is missing");

    object["prefix"] = json!("objects/");
    let error = CloudAssets::registered_file(&object, "object").unwrap_err();
    assert_eq!(error.code, "DATA_CONFLICT");
    assert_eq!(error.message, "Object byte count is missing");

    object["descriptor"]["files"]["object"]["bytes"] = json!(0);
    assert_eq!(
        CloudAssets::registered_file(&object, "object").unwrap(),
        ("objects/", 0, "")
    );
}
