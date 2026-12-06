declare module "@vindcom/bot-console" {
  type ConsoleDb = ReturnType<typeof import("@vindcom/admin-console-core").db>
  type ConsoleSchema = typeof import("#schema")
  type ConsoleWriter = Pick<ConsoleDb, "insert">
  export type BotConsoleTx = Parameters<Parameters<ConsoleDb["transaction"]>[0]>[0]
  export type BotConsoleHost = import("@vindcom/platform-core/enterprise-contracts/bot-host").BotHostConsoleHost<
    ConsoleSchema,
    ConsoleWriter
  >
  export const createBotConsole: import("@vindcom/platform-core/enterprise-contracts/bot-host").BotHostConsoleFactory<
    ConsoleSchema,
    ConsoleWriter,
    BotConsoleTx
  >
}
