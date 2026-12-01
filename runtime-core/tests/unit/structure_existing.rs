use super::*;
// @wu-test type=unit | scope=structure | protects=executable SVG and external paints never enter saved diagrams
#[test]
fn sanitizes_active_svg() {
    let output=sanitize_svg(r#"<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="20" fill="url(https://bad)"/><text>A &amp; B</text></svg>"#,&json!([0,0,100,100])).unwrap();
    assert!(!output.contains("script"));
    assert!(!output.contains("onload"));
    assert!(!output.contains("https"));
    assert!(output.contains("A &amp; B"));
    assert!(sanitize_svg("<!DOCTYPE svg><svg/>", &json!([0, 0, 1, 1])).is_err());
}

// @wu-test type=boundary | scope=structure::validate, normalize_component, update | protects=malformed component configuration or presentation reaches diagram handling with a different error
#[test]
fn structure_operations_agree_on_invalid_presentation() {
    for (mut component, message) in [
        (
            json!({"kind":"legacy","config":null,"presentation":false}),
            "Component config must be an object",
        ),
        (
            json!({"kind":"legacy","config":{"presentation":false}}),
            "Presentation must be an object",
        ),
        (
            json!({"kind":"table","presentation":null}),
            "Presentation must be an object",
        ),
    ] {
        for error in [
            validate(&component).unwrap_err(),
            normalize_component(&mut component).unwrap_err(),
            update(None, &mut component).unwrap_err(),
        ] {
            assert_eq!(error.code, "INVALID_DOCUMENT");
            assert_eq!(error.message, message);
        }
    }
}
