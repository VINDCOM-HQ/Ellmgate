use serde_json::{Value, json};

const DESC_INVALID: &str = "Internal placeholder; never call this tool";
const DESC_QUESTION: &str = crate::tools::question_tool::DESCRIPTION;
const DESC_BASH: &str = include_str!("../assets/tools/bash.txt");
const DESC_READ: &str = include_str!("../assets/tools/read.txt");
const DESC_GLOB: &str = include_str!("../assets/tools/glob.txt");
const DESC_GREP: &str = include_str!("../assets/tools/grep.txt");
const DESC_EDIT: &str = include_str!("../assets/tools/edit.txt");
const DESC_WRITE: &str = include_str!("../assets/tools/write.txt");
const DESC_OFFICE_WRITE: &str = include_str!("../assets/tools/office-write.txt");
const DESC_WEBFETCH: &str = include_str!("../assets/tools/webfetch.txt");
const DESC_TODOWRITE: &str = include_str!("../assets/tools/todowrite.txt");
const DESC_WEBSEARCH: &str = include_str!("../assets/tools/websearch.txt");
const DESC_SESSION_SEARCH: &str = include_str!("../assets/tools/session-search.txt");
const DESC_APPLY_PATCH: &str = include_str!("../assets/tools/apply_patch.txt");
const DESC_PLAN_EXIT: &str = include_str!("../assets/tools/plan-exit.txt");
const DESC_PLAN_ENTER: &str = include_str!("../assets/tools/plan-enter.txt");
const DESC_SPEC_EXIT: &str = include_str!("../assets/tools/spec-exit.txt");
const DESC_SPEC_ENTER: &str = include_str!("../assets/tools/spec-enter.txt");
const DESC_HARNESS_ENTER: &str = include_str!("../assets/tools/harness-enter.txt");
const DESC_HARNESS_EXIT: &str = include_str!("../assets/tools/harness-exit.txt");

const DESC_REMEMBER: &str = crate::tools::memory_tool::REMEMBER_DESCRIPTION;
const DESC_RECALL: &str = crate::tools::memory_tool::RECALL_DESCRIPTION;

const DESC_SKILL: &str =
    "Loads a skill's instructions into the conversation. No skills are installed right now.";

const SCHEMA_INVALID: &str = r##"{"type":"object","properties":{"tool":{"type":"string"},"error":{"type":"string"}},"required":["tool","error"],"additionalProperties":false}"##;

const SCHEMA_QUESTION: &str = crate::tools::question_tool::SCHEMA;

const SCHEMA_BASH: &str = r##"{"type":"object","properties":{"command":{"type":"string","description":"Shell command line to run"},"timeout":{"type":"number","description":"Time limit in milliseconds"},"workdir":{"type":"string","description":"Folder to run in; defaults to the session folder, which a lone cd command changes"},"description":{"type":"string","description":"What the command does, in five to ten words, for example: Runs the unit tests"}},"required":["command","description"],"additionalProperties":false}"##;

const SCHEMA_READ: &str = r##"{"type":"object","properties":{"filePath":{"type":"string","description":"Path of the file to open"},"offset":{"type":"number","description":"Zero-based line to begin at"},"limit":{"type":"number","description":"How many lines to return; 800 when omitted"},"range":{"type":"string","description":"For Excel, PDF and PowerPoint files only: the part to show, such as Sheet1!A1:H200, Sheet1, 3-5 (pages or slides)"}},"required":["filePath"],"additionalProperties":false}"##;

const SCHEMA_GLOB: &str = r##"{"type":"object","properties":{"pattern":{"type":"string","description":"Glob that file paths must match, such as src/**/*.rs"},"path":{"description":"Folder to search; leave the field out to use the working directory","type":"string"}},"required":["pattern"],"additionalProperties":false}"##;

const SCHEMA_GREP: &str = r##"{"type":"object","properties":{"pattern":{"type":"string","description":"Regular expression to look for inside files"},"path":{"description":"Folder to search; the working directory when omitted","type":"string"},"include":{"description":"Only search files whose names match this glob, for example *.rs","type":"string"}},"required":["pattern"],"additionalProperties":false}"##;

const SCHEMA_EDIT: &str = r##"{"type":"object","properties":{"filePath":{"type":"string","description":"Absolute path of the file to change"},"oldString":{"type":"string","description":"Exact text currently in the file"},"newString":{"type":"string","description":"Text that takes its place; must differ from oldString"},"replaceAll":{"description":"Change every match of oldString instead of exactly one; false when omitted","type":"boolean"}},"required":["filePath","oldString","newString"],"additionalProperties":false}"##;

const SCHEMA_WRITE: &str = r##"{"type":"object","properties":{"content":{"type":"string","description":"Full text to store in the file"},"filePath":{"type":"string","description":"Absolute path of the file to create or overwrite"}},"required":["content","filePath"],"additionalProperties":false}"##;

const SCHEMA_OFFICE_WRITE: &str = r##"{"type":"object","properties":{"filePath":{"type":"string","description":"The absolute path for the output file (.docx, .xlsx, .pptx, or .pdf)"},"spec":{"anyOf":[{"type":"object","properties":{"format":{"type":"string","const":"docx"},"mode":{"type":"string","const":"edit"},"theme":{"type":"string"},"operations":{"minItems":1,"type":"array","items":{"type":"object","properties":{"type":{"type":"string","enum":["replaceText","insert","replace","delete","setProperties","appendParagraphs"]},"find":{"type":"string","minLength":1},"replace":{"type":"string"},"matchCase":{"type":"boolean"},"all":{"type":"boolean"},"optional":{"type":"boolean"},"after":{"type":"string"},"before":{"type":"string"},"at":{"type":"string","enum":["start","end"]},"target":{"type":"string"},"content":{"type":"array"},"paragraphs":{"type":"array"},"title":{"type":"string"},"subject":{"type":"string"},"author":{"type":"string"},"keywords":{"type":"string"},"description":{"type":"string"}},"required":["type"],"additionalProperties":false}}},"required":["format","mode","operations"],"additionalProperties":false},{"type":"object","properties":{"format":{"type":"string","const":"docx"},"mode":{"type":"string","const":"create"},"theme":{"type":"string","enum":["professional","modern","minimal","warm"]},"page":{"type":"object","properties":{"size":{"type":"string","enum":["A4","Letter","Legal","A3","A5"]},"orientation":{"type":"string","enum":["portrait","landscape"]},"margins":{}},"additionalProperties":false},"properties":{"type":"object","properties":{"title":{"type":"string"},"subject":{"type":"string"},"author":{"type":"string"},"keywords":{"type":"string"},"company":{"type":"string"},"description":{"type":"string"}},"additionalProperties":false},"cover":{"type":"object","properties":{"title":{"type":"string"},"subtitle":{"type":"string"},"author":{"type":"string"},"organisation":{"type":"string"},"date":{"type":"string"}},"required":["title"],"additionalProperties":false},"toc":{"anyOf":[{"type":"boolean"},{"type":"object","properties":{"depth":{"type":"number","minimum":1,"maximum":6}},"additionalProperties":false}]},"header":{"anyOf":[{"type":"string"},{"type":"object","properties":{"left":{"type":"string"},"centre":{"type":"string"},"right":{"type":"string"}},"additionalProperties":false}]},"footer":{"anyOf":[{"type":"string"},{"type":"object","properties":{"left":{"type":"string"},"centre":{"type":"string"},"right":{"type":"string"}},"additionalProperties":false}]},"content":{"type":"array","items":{"description":"Markdown text, or an object with type heading, paragraph, list, table, image, chart, callout, quote, code, kpis, pageBreak, rule or toc"}},"paragraphs":{"type":"array","items":{"description":"Markdown text, or an object with type heading, paragraph, list, table, image, chart, callout, quote, code, kpis, pageBreak, rule or toc"}}},"additionalProperties":false},{"type":"object","properties":{"format":{"type":"string","const":"xlsx"},"mode":{"type":"string","const":"edit"},"operations":{"minItems":1,"type":"array","items":{"oneOf":[{"type":"object","properties":{"type":{"type":"string","const":"replaceText"},"find":{"type":"string","minLength":1},"replace":{"type":"string"}},"required":["type","find","replace"],"additionalProperties":false},{"type":"object","properties":{"type":{"type":"string","const":"addSheets"},"sheets":{"minItems":1,"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"data":{"type":"array","items":{"type":"array","items":{"anyOf":[{"type":"string"},{"type":"number"},{"type":"boolean"},{"type":"null"}]}}}},"required":["name","data"],"additionalProperties":false}}},"required":["type","sheets"],"additionalProperties":false}]}}},"required":["format","mode","operations"],"additionalProperties":false},{"type":"object","properties":{"format":{"type":"string","const":"xlsx"},"mode":{"type":"string","const":"create"},"theme":{"type":"string","enum":["professional","modern","minimal","warm"]},"properties":{"type":"object","properties":{"title":{"type":"string"},"subject":{"type":"string"},"author":{"type":"string"},"manager":{"type":"string"},"company":{"type":"string"},"category":{"type":"string"},"keywords":{"type":"string"},"comments":{"type":"string"}},"additionalProperties":false},"names":{"type":"object","additionalProperties":{"type":"string"}},"sheets":{"minItems":1,"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":31},"rows":{"type":"array","items":{"type":"array","items":{"description":"A number, true/false, null, text, a formula string starting with =, or an object with v, f, text, date, format, style, link or note"}}},"data":{"type":"array","items":{"type":"array","items":{"description":"A number, true/false, null, text, a formula string starting with =, or an object with v, f, text, date, format, style, link or note"}}},"start":{"type":"string"},"header":{"type":"boolean"},"cells":{"type":"object","additionalProperties":{"description":"A number, true/false, null, text, a formula string starting with =, or an object with v, f, text, date, format, style, link or note"}},"columns":{"type":"array","items":{"type":"object","properties":{"width":{"type":"number"},"format":{"type":"string"},"style":{},"hidden":{"type":"boolean"}},"additionalProperties":false}},"freeze":{"type":"string"},"merges":{"type":"array","items":{"type":"string"}},"autofilter":{"type":"string"},"tables":{"type":"array","items":{"type":"object","properties":{"range":{"type":"string"},"name":{"type":"string"},"style":{"type":"string"},"totals":{"type":"object","additionalProperties":{"type":"string"}},"banded":{"type":"boolean"},"filter":{"type":"boolean"}},"required":["range"],"additionalProperties":false}},"conditionalFormats":{"type":"array","items":{"type":"object","properties":{"range":{"type":"string"},"type":{"type":"string"}},"required":["range","type"]}},"validations":{"type":"array","items":{"type":"object","properties":{"range":{"type":"string"}},"required":["range"]}},"charts":{"type":"array","items":{"type":"object","properties":{"type":{"type":"string"},"series":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"values":{"type":"string"},"colour":{"type":"string"}},"required":["values"],"additionalProperties":false}}},"required":["type","series"]}},"notes":{"type":"object","additionalProperties":{"type":"string"}},"tabColour":{"type":"string"},"hidden":{"type":"boolean"},"landscape":{"type":"boolean"},"fitToWidth":{"type":"boolean"},"gridlines":{"type":"boolean"},"zoom":{"type":"number"}},"required":["name"],"additionalProperties":false}}},"required":["format","sheets"],"additionalProperties":false},{"type":"object","properties":{"format":{"type":"string","const":"pptx"},"mode":{"type":"string","const":"edit"},"operations":{"minItems":1,"type":"array","items":{"oneOf":[{"type":"object","properties":{"type":{"type":"string","const":"replaceText"},"find":{"type":"string","minLength":1},"replace":{"type":"string"},"slideIndex":{"type":"integer","minimum":0,"maximum":9007199254740991}},"required":["type","find","replace"],"additionalProperties":false},{"type":"object","properties":{"type":{"type":"string","const":"appendSlides"},"slides":{"minItems":1,"type":"array","items":{"type":"object","properties":{"title":{"type":"string"},"content":{"type":"array","items":{"oneOf":[{"type":"object","properties":{"type":{"type":"string","const":"text"},"text":{"type":"string"},"bold":{"type":"boolean"},"fontSize":{"type":"number"}},"required":["type","text"],"additionalProperties":false},{"type":"object","properties":{"type":{"type":"string","const":"bullets"},"items":{"minItems":1,"type":"array","items":{"type":"string"}}},"required":["type","items"],"additionalProperties":false},{"type":"object","properties":{"type":{"type":"string","const":"table"},"rows":{"minItems":1,"type":"array","items":{"type":"array","items":{"type":"string"}}}},"required":["type","rows"],"additionalProperties":false}]}}},"additionalProperties":false}}},"required":["type","slides"],"additionalProperties":false}]}}},"required":["format","mode","operations"],"additionalProperties":false},{"type":"object","properties":{"format":{"type":"string","const":"pptx"},"mode":{"type":"string","const":"create"},"theme":{"type":"string","enum":["professional","modern","minimal","warm"]},"size":{"type":"string","enum":["16:9","4:3"]},"footer":{"type":"string"},"slideNumbers":{"type":"boolean"},"properties":{"type":"object","properties":{"title":{"type":"string"},"author":{"type":"string"},"subject":{"type":"string"}},"additionalProperties":false},"slides":{"minItems":1,"type":"array","items":{"type":"object","properties":{"layout":{"type":"string","enum":["title","section","content","agenda","twoColumn","comparison","imageLeft","imageRight","fullImage","chart","table","kpis","quote","closing","blank"]},"title":{"type":"string"},"subtitle":{"type":"string"},"body":{"type":"string"},"left":{},"right":{},"leftTitle":{"type":"string"},"rightTitle":{"type":"string"},"image":{},"chart":{"type":"object"},"table":{},"kpis":{"type":"array"},"items":{"type":"array","items":{"type":"string"}},"quote":{"type":"string"},"attribution":{"type":"string"},"notes":{"type":"string"},"content":{"type":"array"}},"additionalProperties":false}}},"required":["format","slides"],"additionalProperties":false},{"type":"object","properties":{"format":{"type":"string","const":"pdf"},"mode":{"type":"string","const":"edit"},"operations":{"minItems":1,"type":"array","items":{"oneOf":[{"type":"object","properties":{"type":{"type":"string","const":"merge"},"files":{"minItems":2,"type":"array","items":{"type":"string"}}},"required":["type","files"],"additionalProperties":false},{"type":"object","properties":{"type":{"type":"string","const":"split"},"pageRanges":{"minItems":1,"type":"array","items":{"type":"string"}}},"required":["type","pageRanges"],"additionalProperties":false},{"type":"object","properties":{"type":{"type":"string","const":"rotate"},"pages":{"minItems":1,"type":"array","items":{"type":"integer","minimum":1,"maximum":9007199254740991}},"degrees":{"anyOf":[{"type":"number","const":90},{"type":"number","const":180},{"type":"number","const":270}]}},"required":["type","pages","degrees"],"additionalProperties":false},{"type":"object","properties":{"type":{"type":"string","const":"addText"},"text":{"type":"string"},"page":{"type":"integer","minimum":1,"maximum":9007199254740991},"x":{"type":"number"},"y":{"type":"number"},"fontSize":{"type":"number"}},"required":["type","text","page","x","y"],"additionalProperties":false},{"type":"object","properties":{"type":{"type":"string","const":"addWatermark"},"text":{"type":"string"},"fontSize":{"type":"number"},"opacity":{"type":"number","minimum":0,"maximum":1}},"required":["type","text"],"additionalProperties":false}]}}},"required":["format","mode","operations"],"additionalProperties":false},{"type":"object","properties":{"format":{"type":"string","const":"pdf"},"pages":{"minItems":1,"type":"array","items":{"type":"object","properties":{"content":{"minItems":1,"type":"array","items":{"oneOf":[{"type":"object","properties":{"type":{"type":"string","const":"heading"},"text":{"type":"string"},"level":{"type":"number","minimum":1,"maximum":6}},"required":["type","text"],"additionalProperties":false},{"type":"object","properties":{"type":{"type":"string","const":"text"},"text":{"type":"string"},"fontSize":{"type":"number"},"bold":{"type":"boolean"}},"required":["type","text"],"additionalProperties":false},{"type":"object","properties":{"type":{"type":"string","const":"table"},"rows":{"minItems":1,"type":"array","items":{"type":"array","items":{"type":"string"}}}},"required":["type","rows"],"additionalProperties":false},{"type":"object","properties":{"type":{"type":"string","const":"pageBreak"}},"required":["type"],"additionalProperties":false}]}}},"required":["content"],"additionalProperties":false}},"metadata":{"type":"object","properties":{"title":{"type":"string"},"author":{"type":"string"},"subject":{"type":"string"}},"additionalProperties":false}},"required":["format","pages"],"additionalProperties":false}],"description":"Description of the document to produce"}},"required":["filePath","spec"],"additionalProperties":false}"##;

const SCHEMA_WEBFETCH: &str = crate::tools::webfetch::PARAMETERS;

const SCHEMA_TODOWRITE: &str = r##"{"type":"object","properties":{"todos":{"type":"array","items":{"type":"object","properties":{"content":{"type":"string","description":"What needs doing, in a short phrase"},"status":{"type":"string","description":"One of pending, in_progress, completed or cancelled"},"priority":{"type":"string","description":"One of high, medium or low"},"id":{"type":"string","description":"Stable id for this item"}},"required":["content","status","priority","id"],"additionalProperties":false},"description":"The whole list as it should now stand"}},"required":["todos"],"additionalProperties":false}"##;

const SCHEMA_WEBSEARCH: &str = crate::tools::websearch::PARAMETERS;

const SCHEMA_SESSION_SEARCH: &str = r##"{"type":"object","properties":{"query":{"type":"string","description":"The search pattern or technical term to find in past transcripts"},"limit":{"description":"Most results to return; 20 when omitted","type":"number"}},"required":["query"],"additionalProperties":false}"##;

const SCHEMA_REMEMBER: &str = crate::tools::memory_tool::REMEMBER_PARAMETERS;

const SCHEMA_RECALL: &str = crate::tools::memory_tool::RECALL_PARAMETERS;

const SCHEMA_SKILL: &str = r##"{"type":"object","properties":{"name":{"type":"string","description":"Skill name as listed in available_skills"}},"required":["name"],"additionalProperties":false}"##;

const SCHEMA_APPLY_PATCH: &str = r##"{"type":"object","properties":{"patchText":{"type":"string","description":"Patch in the *** Begin Patch format covering every change"}},"required":["patchText"],"additionalProperties":false}"##;

const SCHEMA_EMPTY: &str = r##"{"type":"object","properties":{},"additionalProperties":false}"##;

fn schema(raw: &str) -> Value {
    serde_json::from_str(raw).unwrap_or_else(|_| json!({}))
}

fn entry(id: &str, description: &str, parameters: Value) -> Value {
    json!({
        "id": id,
        "description": description,
        "parameters": parameters,
    })
}

fn use_apply_patch(model_id: &str) -> bool {
    model_id.contains("gpt-") && !model_id.contains("oss") && !model_id.contains("gpt-4")
}

fn model_keeps(id: &str, use_patch: bool) -> bool {
    match id {
        "websearch" => true,
        "apply_patch" => use_patch,
        "edit" | "write" => !use_patch,
        _ => true,
    }
}

fn websearch_description() -> String {
    let iso = crate::clock::iso8601_millis(crate::clock::now_ms());
    let date = iso.get(..10).unwrap_or(iso.as_str());
    DESC_WEBSEARCH.replacen("{{date}}", date, 1)
}

fn function_entry(definition: &Value) -> Option<Value> {
    let function = definition.get("function")?;
    let id = function.get("name").and_then(Value::as_str)?;
    let description = function
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("");
    let parameters = function
        .get("parameters")
        .cloned()
        .unwrap_or_else(|| json!({}));
    Some(entry(id, description, parameters))
}

fn declarative_entries(directory: &str) -> Vec<Value> {
    crate::declarative::plugins::definitions(directory)
        .iter()
        .filter_map(function_entry)
        .collect()
}

fn dispatch_entries(directory: &str) -> Vec<Value> {
    crate::tools::task_teammate::definitions(directory)
        .iter()
        .filter_map(function_entry)
        .collect()
}

pub fn tool_catalog(config: &Value, model_id: &str, directory: &str) -> Vec<Value> {
    tool_catalog_with(
        config,
        model_id,
        directory,
        &crate::tool_seam::definitions(config),
    )
}

fn tool_catalog_with(
    config: &Value,
    model_id: &str,
    directory: &str,
    extension_tools: &[crate::tool_seam::ExtensionToolDefinition],
) -> Vec<Value> {
    let use_patch = use_apply_patch(model_id);
    let mut entries: Vec<Value> = vec![
        entry("invalid", DESC_INVALID, schema(SCHEMA_INVALID)),
        entry("question", DESC_QUESTION, schema(SCHEMA_QUESTION)),
        entry("bash", DESC_BASH, schema(SCHEMA_BASH)),
        entry("read", DESC_READ, schema(SCHEMA_READ)),
        entry("glob", DESC_GLOB, schema(SCHEMA_GLOB)),
        entry("grep", DESC_GREP, schema(SCHEMA_GREP)),
        entry("edit", DESC_EDIT, schema(SCHEMA_EDIT)),
        entry("write", DESC_WRITE, schema(SCHEMA_WRITE)),
        entry(
            "office_write",
            DESC_OFFICE_WRITE,
            schema(SCHEMA_OFFICE_WRITE),
        ),
    ];
    entries.extend(dispatch_entries(directory));
    entries.extend([
        entry("webfetch", DESC_WEBFETCH, schema(SCHEMA_WEBFETCH)),
        entry("todowrite", DESC_TODOWRITE, schema(SCHEMA_TODOWRITE)),
        entry(
            "websearch",
            &websearch_description(),
            schema(SCHEMA_WEBSEARCH),
        ),
        entry(
            "session_search",
            DESC_SESSION_SEARCH,
            schema(SCHEMA_SESSION_SEARCH),
        ),
    ]);
    if crate::memory::is_enabled(config) {
        entries.push(entry("remember", DESC_REMEMBER, schema(SCHEMA_REMEMBER)));
        entries.push(entry("recall", DESC_RECALL, schema(SCHEMA_RECALL)));
    }
    entries.extend(
        extension_tools
            .iter()
            .map(crate::tool_seam::ExtensionToolDefinition::catalog_entry),
    );
    entries.push(entry("skill", DESC_SKILL, schema(SCHEMA_SKILL)));
    entries.push(entry(
        "apply_patch",
        DESC_APPLY_PATCH,
        schema(SCHEMA_APPLY_PATCH),
    ));
    entries.push(entry("plan_exit", DESC_PLAN_EXIT, schema(SCHEMA_EMPTY)));
    entries.push(entry("plan_enter", DESC_PLAN_ENTER, schema(SCHEMA_EMPTY)));
    entries.push(entry("spec_exit", DESC_SPEC_EXIT, schema(SCHEMA_EMPTY)));
    entries.push(entry("spec_enter", DESC_SPEC_ENTER, schema(SCHEMA_EMPTY)));
    entries.push(entry(
        "harness_enter",
        DESC_HARNESS_ENTER,
        schema(SCHEMA_EMPTY),
    ));
    entries.push(entry(
        "harness_exit",
        DESC_HARNESS_EXIT,
        schema(SCHEMA_EMPTY),
    ));

    entries.extend(declarative_entries(directory));

    entries
        .into_iter()
        .filter(|item| {
            let id = item.get("id").and_then(Value::as_str).unwrap_or_default();
            model_keeps(id, use_patch)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(entries: &[Value]) -> Vec<String> {
        entries
            .iter()
            .map(|item| {
                item.get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string()
            })
            .collect()
    }

    fn empty_directory() -> String {
        let mut dir = std::env::temp_dir();
        dir.push(format!("ellmgate-tool-catalog-{}", crate::clock::now_ms()));
        let _ = std::fs::create_dir_all(&dir);
        dir.to_string_lossy().to_string()
    }

    fn extension_tool() -> crate::tool_seam::ExtensionToolDefinition {
        crate::tool_seam::ExtensionToolDefinition {
            name: "extension_lookup",
            description: "Looks something up for an installed extension",
            parameters: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        }
    }

    #[test]
    fn extension_tools_follow_the_memory_tools_with_their_own_description_and_parameters() {
        let directory = empty_directory();
        let tool = extension_tool();
        let catalog = tool_catalog_with(
            &json!({ "experimental": { "memory": true } }),
            "claude-sonnet",
            &directory,
            std::slice::from_ref(&tool),
        );
        let got = ids(&catalog);
        let recall = got.iter().position(|id| id == "recall");
        let extension = got.iter().position(|id| id == "extension_lookup");
        let skill = got.iter().position(|id| id == "skill");
        assert!(recall < extension && extension < skill, "{got:?}");
        let item = catalog
            .iter()
            .find(|item| item.get("id") == Some(&json!("extension_lookup")))
            .expect("extension tool present");
        assert_eq!(item, &tool.catalog_entry());
    }

    #[test]
    fn the_community_catalog_offers_no_extension_tool() {
        let directory = empty_directory();
        let community = tool_catalog(
            &json!({ "anyExtension": { "enabled": true } }),
            "claude-sonnet",
            &directory,
        );
        let without = tool_catalog_with(&json!({}), "claude-sonnet", &directory, &[]);
        assert_eq!(ids(&community), ids(&without));
    }

    #[test]
    fn the_turn_sends_the_extension_tool_definitions_with_the_other_tools() {
        let turn = include_str!("prompt/turn.rs");
        assert!(turn.contains("crate::tool_seam::definitions("));
    }

    #[test]
    fn all_schemas_parse() {
        let raws = [
            SCHEMA_INVALID,
            SCHEMA_QUESTION,
            SCHEMA_BASH,
            SCHEMA_READ,
            SCHEMA_GLOB,
            SCHEMA_GREP,
            SCHEMA_EDIT,
            SCHEMA_WRITE,
            SCHEMA_OFFICE_WRITE,
            SCHEMA_WEBFETCH,
            SCHEMA_TODOWRITE,
            SCHEMA_WEBSEARCH,
            SCHEMA_SESSION_SEARCH,
            SCHEMA_REMEMBER,
            SCHEMA_RECALL,
            SCHEMA_SKILL,
            SCHEMA_APPLY_PATCH,
            SCHEMA_EMPTY,
        ];
        for raw in raws {
            let parsed: Result<Value, _> = serde_json::from_str(raw);
            assert!(parsed.is_ok(), "schema failed to parse: {raw}");
            assert_eq!(parsed.unwrap()["type"], json!("object"));
        }
    }

    #[test]
    fn full_config_gpt_orders_apply_patch_over_edit_write() {
        let config = json!({
            "experimental": { "memory": true, "batch_tool": true },
        });
        let directory = empty_directory();
        let catalog = tool_catalog(&config, "gpt-5-codex", &directory);
        let expected = [
            "invalid",
            "question",
            "bash",
            "read",
            "glob",
            "grep",
            "office_write",
            "task",
            "teammate",
            "webfetch",
            "todowrite",
            "websearch",
            "session_search",
            "remember",
            "recall",
            "skill",
            "apply_patch",
            "plan_exit",
            "plan_enter",
            "spec_exit",
            "spec_enter",
            "harness_enter",
            "harness_exit",
        ];
        let got = ids(&catalog);
        assert!(
            got.starts_with(&expected.map(String::from)),
            "catalog order mismatch: {got:?}"
        );
        assert!(!got.contains(&String::from("edit")));
        assert!(!got.contains(&String::from("write")));
        assert!(!got.contains(&String::from("batch")));
    }

    #[test]
    fn minimal_config_non_gpt_keeps_edit_write_and_every_interface_tool() {
        let config = json!({});
        let directory = empty_directory();
        let catalog = tool_catalog(&config, "claude-sonnet", &directory);
        let expected = [
            "invalid",
            "question",
            "bash",
            "read",
            "glob",
            "grep",
            "edit",
            "write",
            "office_write",
            "task",
            "teammate",
            "webfetch",
            "todowrite",
            "websearch",
            "session_search",
            "skill",
            "plan_exit",
            "plan_enter",
            "spec_exit",
            "spec_enter",
            "harness_enter",
            "harness_exit",
        ];
        let got = ids(&catalog);
        assert!(
            got.starts_with(&expected.map(String::from)),
            "catalog order mismatch: {got:?}"
        );
        assert!(!got.contains(&String::from("apply_patch")));
        assert!(!got.contains(&String::from("remember")));
        assert!(!got.contains(&String::from("batch")));
    }

    #[test]
    fn entries_carry_description_and_parameters() {
        let config = json!({});
        let directory = empty_directory();
        let catalog = tool_catalog(&config, "claude-sonnet", &directory);
        let read_item = catalog
            .iter()
            .find(|item| item.get("id") == Some(&json!("read")))
            .expect("read tool present");
        assert_eq!(
            read_item.get("parameters"),
            Some(&schema(SCHEMA_READ)),
            "read parameters must match transcribed schema"
        );
        assert_eq!(read_item.get("description"), Some(&json!(DESC_READ)));

        let office_item = catalog
            .iter()
            .find(|item| item.get("id") == Some(&json!("office_write")))
            .expect("office_write tool present");
        let office_params = office_item.get("parameters").expect("office parameters");
        assert!(
            office_params
                .get("properties")
                .and_then(|properties| properties.get("spec"))
                .and_then(|spec| spec.get("anyOf"))
                .is_some()
        );
        assert_eq!(
            office_params.get("required"),
            Some(&json!(["filePath", "spec"]))
        );
    }

    #[test]
    fn task_and_teammate_entries_are_the_turn_definitions() {
        let directory = empty_directory();
        let catalog = tool_catalog(&json!({}), "claude-sonnet", &directory);
        for definition in crate::tools::task_teammate::definitions(&directory) {
            let function = &definition["function"];
            let item = catalog
                .iter()
                .find(|item| item.get("id") == function.get("name"))
                .expect("dispatch tool present");
            assert_eq!(item.get("description"), function.get("description"));
            assert_eq!(item.get("parameters"), function.get("parameters"));
        }
    }

    #[test]
    fn websearch_description_substitutes_date() {
        let description = websearch_description();
        assert!(!description.contains("{{date}}"));
    }
}
