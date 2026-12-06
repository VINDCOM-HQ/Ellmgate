pub const MAX_TOOL_OUTPUT_BYTES: usize = 50 * 1024;

const TAIL_SHARE: usize = 4;

fn floor_boundary(text: &str, at: usize) -> usize {
    let mut at = at.min(text.len());
    while at > 0 && !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

fn ceil_boundary(text: &str, at: usize) -> usize {
    let mut at = at.min(text.len());
    while at < text.len() && !text.is_char_boundary(at) {
        at += 1;
    }
    at
}

fn left_out_note(total: usize, left_out: usize) -> String {
    format!(
        "\n\n[{left_out} bytes of this tool output were left out here: the tool returned {total} bytes and the engine passes at most {MAX_TOOL_OUTPUT_BYTES} bytes of a tool's output to the model, keeping its start and its end. Narrow the command, search or file range to see the part that was left out.]\n\n"
    )
}

#[must_use]
pub fn cap_tool_output(output: String) -> String {
    let total = output.len();
    if total <= MAX_TOOL_OUTPUT_BYTES {
        return output;
    }
    let tail_bytes = MAX_TOOL_OUTPUT_BYTES / TAIL_SHARE;
    let head_end = floor_boundary(&output, MAX_TOOL_OUTPUT_BYTES - tail_bytes);
    let tail_start = ceil_boundary(&output, total - tail_bytes);
    let note = left_out_note(total, tail_start - head_end);
    let mut capped = String::with_capacity(head_end + note.len() + (total - tail_start));
    capped.push_str(&output[..head_end]);
    capped.push_str(&note);
    capped.push_str(&output[tail_start..]);
    capped
}

#[cfg(test)]
#[path = "output_cap_tests.rs"]
mod tests;
