export const ASSISTANT_INTERACTION_PROMPT = "Run the scripted planning and questions exercise."
export const ASSISTANT_INTERACTION_REPLY = "The plan reflects your answers."
export const ASSISTANT_INTERACTION_CUSTOM = "Smoke test"
export const ASSISTANT_INTERACTION_NOTE = "Release on Thursday"

export const ASSISTANT_QUESTIONS = [
  {
    header: "Channel",
    question: "Which release channel should we use?",
    options: [
      { label: "Preview", description: "Ship to the preview group first." },
      { label: "Stable", description: "Ship to the stable group." },
    ],
  },
  {
    header: "Coverage",
    question: "Which checks should we run?",
    multiple: true,
    options: [
      { label: "Unit tests", description: "Verify individual components." },
      { label: "Browser tests", description: "Cover the full interface and keyboard flow when the viewport is narrow." },
    ],
  },
  {
    header: "Notes",
    question: "Is there anything else we should know?",
    options: [],
  },
]
