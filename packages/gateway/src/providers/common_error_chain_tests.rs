use super::*;

#[derive(Debug)]
struct ChainedTestError {
    message: &'static str,
    source: Option<Box<ChainedTestError>>,
}

impl std::fmt::Display for ChainedTestError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for ChainedTestError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        self.source
            .as_deref()
            .map(|e| e as &(dyn std::error::Error + 'static))
    }
}

#[test]
fn describe_error_chain_includes_every_nested_cause() {
    let err = ChainedTestError {
        message: "error sending request",
        source: Some(Box::new(ChainedTestError {
            message: "connection reset by peer",
            source: Some(Box::new(ChainedTestError {
                message: "os error 54",
                source: None,
            })),
        })),
    };
    assert_eq!(
        describe_error_chain(&err),
        "error sending request: connection reset by peer: os error 54"
    );
}

#[test]
fn describe_error_chain_handles_a_bare_error_with_no_source() {
    let err = ChainedTestError {
        message: "dns resolution failed",
        source: None,
    };
    assert_eq!(describe_error_chain(&err), "dns resolution failed");
}
