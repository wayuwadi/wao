package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import org.junit.jupiter.api.Test;

class OrcaCliProcessTest {
    private static final String SAMPLE_PAIRING_CODE = "orca://pair?host=127.0.0.1&port=49152&token=secret_tok_987654";

    @Test
    void injectsPairingCodeAndEnvironmentOnlyViaSubprocessEnvNeverCommandArgs() {
        ProcessBuilder pb = OrcaCliProcess.buildProcessBuilder(
                "orca",
                List.of("agent", "models", "--worktree", "folder:ask-ai", "--json"),
                SAMPLE_PAIRING_CODE,
                "windows2-local");

        assertThat(pb.command()).containsExactly("orca", "agent", "models", "--worktree", "folder:ask-ai", "--json");
        assertThat(String.join(" ", pb.command())).doesNotContain("secret_tok_987654").doesNotContain("--pairing-code");
        assertThat(pb.environment().get("ORCA_PAIRING_CODE")).isEqualTo(SAMPLE_PAIRING_CODE);
        assertThat(pb.environment().get("ORCA_ENVIRONMENT")).isEqualTo("windows2-local");

        assertThatThrownBy(() -> OrcaCliProcess.buildProcessBuilder(
                "orca", List.of("agent", "models", "--pairing-code", SAMPLE_PAIRING_CODE), SAMPLE_PAIRING_CODE, ""))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("禁止");
    }

    @Test
    void redactsPairingCodesUrlsAndLocalPathsFromErrors() {
        String raw = "failed dialing " + SAMPLE_PAIRING_CODE
                + " with ORCA_PAIRING_CODE=abc123 at C:\\Users\\wobus\\AppData\\Roaming\\orca\\state.json and /Users/wage/secret/key";
        String safe = OrcaCliProcess.sanitizeUserFacingError(raw, SAMPLE_PAIRING_CODE);

        assertThat(safe)
                .doesNotContain("secret_tok_987654")
                .doesNotContain("abc123")
                .doesNotContain("C:\\Users\\wobus")
                .doesNotContain("/Users/wage/secret")
                .contains("[REDACTED]")
                .contains("[local-path]");
    }

    @Test
    void parsesInstalledAgentsAndModelsFromRealOrcaJsonContract() throws Exception {
        String installedJson = """
                {
                  "id": "cebf5acc-0390-4587-8f29-71ad6403866d",
                  "ok": true,
                  "result": {
                    "agents": [
                      { "id": "codex", "name": "Codex", "default": true },
                      { "id": "antigravity", "name": "Antigravity", "default": false },
                      { "id": "--bad flag", "name": "Bad", "default": false }
                    ]
                  }
                }
                """;
        var agents = OrcaCliProcess.parseInstalledAgents(installedJson);
        assertThat(agents).hasSize(2);
        assertThat(agents.get(0)).isEqualTo(new OrcaCliProcess.InstalledAgent("codex", "Codex", true));
        assertThat(agents.get(1)).isEqualTo(new OrcaCliProcess.InstalledAgent("antigravity", "Antigravity", false));

        String modelsJson = """
                {
                  "id": "c4c59ee6-bedd-4a1b-9124-5502143a4ce5",
                  "ok": true,
                  "result": [
                    {
                      "agent": "codex",
                      "origin": "probe",
                      "models": [
                        {
                          "id": "gpt-6-luna",
                          "label": "GPT-6-Luna",
                          "description": "Fast model",
                          "isDefault": false,
                          "efforts": [
                            { "value": "low", "label": "Low" },
                            { "value": "medium", "label": "Medium" }
                          ],
                          "defaultEffort": "medium"
                        }
                      ],
                      "fetchedAt": 1798600959003
                    },
                    {
                      "agent": "antigravity",
                      "origin": "live-session",
                      "models": [
                        {
                          "id": "gemini-4-neon",
                          "label": "Gemini Neon",
                          "isDefault": true,
                          "efforts": [
                            { "value": "low", "label": "Low" },
                            { "value": "high", "label": "High" }
                          ],
                          "declaredDefaultEffort": "high"
                        },
                        {
                          "id": "gemini-pro-orchestrator-neon",
                          "label": "Orchestrator (Neon)",
                          "isDefault": false,
                          "efforts": []
                        }
                      ],
                      "fetchedAt": 1798601071175
                    }
                  ]
                }
                """;
        var groups = OrcaCliProcess.parseModelsCatalog(modelsJson);
        assertThat(groups).hasSize(2);
        assertThat(groups.get(0).agent()).isEqualTo("codex");
        assertThat(groups.get(0).models().get(0).id()).isEqualTo("gpt-6-luna");
        assertThat(groups.get(0).models().get(0).efforts()).containsExactly("low", "medium");
        assertThat(groups.get(1).agent()).isEqualTo("antigravity");
        assertThat(groups.get(1).models().get(0).label()).isEqualTo("Gemini Neon");
        assertThat(groups.get(1).models().get(0).isDefault()).isTrue();
        assertThat(groups.get(1).models().get(0).defaultEffort()).isEqualTo("high");
        assertThat(groups.get(1).models().get(1).efforts()).isEmpty();
    }

    @Test
    void parsesLaunchSendWaitAndReadOutputs() throws Exception {
        var launched = OrcaCliProcess.parseLaunchResult("""
                {"ok":true,"result":{"launch":{"outcome":{"kind":"structured","handle":"orca_session_id:abc-123"}}}}
                """);
        assertThat(launched.sessionHandle()).isEqualTo("orca_session_id:abc-123");
        assertThat(launched.errorDetail()).isNull();

        var terminalFallback = OrcaCliProcess.parseLaunchResult("""
                {"ok":true,"result":{"launch":{"outcome":{"kind":"terminal","handle":"term_1"}}}}
                """);
        assertThat(terminalFallback.errorDetail()).contains("聊天会话");

        var sent = OrcaCliProcess.parseSendResult("""
                {"ok":true,"result":{"requestId":"req-xyz-789"}}
                """);
        assertThat(sent.requestId()).isEqualTo("req-xyz-789");

        var waitedOk = OrcaCliProcess.parseWaitResult("""
                {"ok":true,"result":{"status":"done","turnOutcome":"success"}}
                """, 0, false);
        assertThat(waitedOk.succeeded()).isTrue();
        assertThat(waitedOk.timedOut()).isFalse();

        var waitedTimeout = OrcaCliProcess.parseWaitResult("", 2, false);
        assertThat(waitedTimeout.timedOut()).isTrue();
        assertThat(waitedTimeout.succeeded()).isFalse();

        var read = OrcaCliProcess.parseReadAssistantReply("""
                {
                  "ok": true,
                  "result": {
                    "state": "done",
                    "entries": [
                      { "kind": "message", "role": "user", "text": "hello" },
                      { "kind": "tool", "name": "read_file", "state": "completed" },
                      { "kind": "message", "role": "assistant", "text": "## 结论\\n这是最终回答" }
                    ]
                  }
                }
                """);
        assertThat(read.replyText()).isEqualTo("## 结论\n这是最终回答");
        assertThat(read.state()).isEqualTo("done");
    }
}
