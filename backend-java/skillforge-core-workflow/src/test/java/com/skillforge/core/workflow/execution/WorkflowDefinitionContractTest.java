package com.skillforge.core.workflow.execution;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.skillforge.core.shared.exception.ApiException;
import com.skillforge.core.workflow.WorkflowDraftValidator;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** Workflow 脚本只能引用 DefinitionVersion 内经过摘要核验的静态资源。 */
class WorkflowDefinitionContractTest {
    @Test
    void validatesEveryMenuOptionBeforeAdmission() {
        var first = Map.of("id", "approve", "label", "直接确认", "to", "end");
        var valid = Map.of("id", "review", "label", "复核", "to", "end");
        var end = Map.of("id", "end", "type", "end");
        WorkflowDefinitionContract.validate(Map.of("nodes", List.of(
                Map.of("id", "choose", "type", "menu", "actions", List.of(first, valid)), end)));

        for (var invalid : List.of(
                Map.of("id", "review", "label", "复核", "to", " "),
                Map.of("id", "review", "label", "复核", "to", "removed"),
                Map.of("id", "approve", "label", "复核", "to", "end"),
                Map.of("id", "review", "label", "", "to", "end"),
                Map.of("label", "复核", "to", "end"))) {
            var rejected = assertThrows(WorkflowDefinitionContract.NodeFieldRejected.class,
                    () -> WorkflowDefinitionContract.validate(Map.of("nodes", List.of(
                            end, Map.of("id", "choose", "type", "menu", "actions", List.of(first, invalid))))));
            assertEquals("choose", rejected.nodeId());
            assertEquals(1, rejected.nodeIndex());
            assertTrue(rejected.getMessage().contains("选项 2"));
        }
        assertThrows(WorkflowDefinitionContract.NodeFieldRejected.class,
                () -> WorkflowDefinitionContract.validate(Map.of("nodes",
                        List.of(Map.of("id", "choose", "type", "menu", "actions", List.of()), end))));
    }

    @Test
    void rejectsInvalidFailurePolicyAndRequiresAnExactRecoveryTarget() {
        var recovery = Map.of("id", "review", "type", "output");
        for (String policy : List.of("fail", "message", "goto:review")) {
            WorkflowDefinitionContract.validate(Map.of("nodes", List.of(
                    Map.of("id", "model", "type", "llm", "on_error", policy), recovery)));
        }
        for (Object policy : List.of("", "goto:", "goto: ", "goto:removed", "goto:review ", "continue", true)) {
            var rejected = assertThrows(WorkflowDefinitionContract.NodeFieldRejected.class,
                    () -> WorkflowDefinitionContract.validate(Map.of("nodes", List.of(
                            recovery, Map.of("id", "model", "type", "llm", "on_error", policy)))));
            assertEquals("model", rejected.nodeId());
            assertEquals(1, rejected.nodeIndex());
            assertEquals("on_error", rejected.field());
        }
    }

    @Test
    void edgePriorityKeepsItsExactSignedIntegerAndReportsInvalidField() {
        var edge = new LinkedHashMap<String, Object>(Map.of("from", "start", "to", "end"));
        var definition = Map.<String, Object>of("entry", "start", "nodes",
                List.of(Map.of("id", "start", "type", "start"), Map.of("id", "end", "type", "end")),
                "edges", List.of(edge));
        var parser = new WorkflowParser();
        var validator = new WorkflowDraftValidator();
        assertEquals(0, parser.parse("flow", definition).edges().getFirst().priority());
        for (Number priority : List.of(Integer.MIN_VALUE, new BigDecimal("0.0"), Integer.MAX_VALUE)) {
            edge.put("priority", priority);
            assertEquals(priority.intValue(), parser.parse("flow", definition).edges().getFirst().priority());
        }
        for (Object invalid : List.of(-2147483649L, 2147483648L, new BigDecimal("1.5"), "1")) {
            edge.put("priority", invalid);
            var problem = validator.validate(definition).stream()
                    .filter(candidate -> "WF_EDGE_PRIORITY".equals(candidate.code())).findFirst().orElseThrow();
            assertEquals("edge:start->end", problem.objectRef());
            assertEquals("edges[0].priority", problem.fieldPath());
            assertThrows(ApiException.class, () -> parser.parse("flow", definition));
        }
    }

    @Test
    void permitsInboundEdgesAndNaturalTerminationButRejectsAnyEdgeLeavingAnEndNode() {
        var nodes = List.of(
                Map.of("id", "start", "type", "start"),
                Map.of("id", "finish", "type", "end"),
                Map.of("id", "review", "type", "output", "message", "进入人工复核"));
        var toEnd = Map.of("from", "start", "to", "finish");
        var toNaturalEnd = Map.of("from", "start", "to", "review",
                "condition", "${state.requires_review} == true");
        WorkflowDefinitionContract.validate(Map.of("entry", "start", "nodes", nodes,
                "edges", List.of(toEnd, toNaturalEnd)));

        for (var outbound : List.of(
                Map.of("from", "finish", "to", "review"),
                Map.of("from", "finish", "to", "review", "condition", "${state.requires_review} == true"))) {
            var definition = Map.<String, Object>of("entry", "start", "nodes", nodes,
                    "edges", List.of(toEnd, toNaturalEnd, outbound));
            var rejected = assertThrows(WorkflowDefinitionContract.EndOutboundEdgeRejected.class,
                    () -> WorkflowDefinitionContract.validate(definition));
            assertEquals(2, rejected.edgeIndex());
        }
    }

    @Test
    void permitsOneDefaultPerSourceAndIdentifiesTheSecondDefaultAcrossConditionRepresentations() {
        var nodes = List.of(Map.of("id", "start", "type", "start"),
                Map.of("id", "branch", "type", "condition"), Map.of("id", "review", "type", "end"),
                Map.of("id", "accept", "type", "end"));
        var start = Map.<String, Object>of("from", "start", "to", "branch");
        var conditionalReview = Map.<String, Object>of("from", "branch", "to", "review",
                "condition", "${state.requires_review} == true", "priority", 30);
        var conditionalAccept = Map.<String, Object>of("from", "branch", "to", "accept",
                "condition", "${state.approved} == true", "priority", 10);
        var firstDefault = Map.<String, Object>of("from", "branch", "to", "review", "priority", 20);
        var omitted = Map.<String, Object>of("from", "branch", "to", "accept", "priority", 1);
        var explicitNull = new LinkedHashMap<>(omitted);
        explicitNull.put("condition", null);
        for (var fallback : List.of(omitted, explicitNull,
                Map.<String, Object>of("from", "branch", "to", "accept", "condition", "", "priority", 1),
                Map.<String, Object>of("from", "branch", "to", "accept", "condition", " \t ", "priority", 1))) {
            WorkflowDefinitionContract.validate(Map.of("entry", "start", "nodes", nodes,
                    "edges", List.of(start, conditionalReview, conditionalAccept, fallback)));

            var duplicate = Map.<String, Object>of("entry", "start", "nodes", nodes,
                    "edges", List.of(start, conditionalReview, firstDefault, conditionalAccept, fallback));
            var rejected = assertThrows(WorkflowDefinitionContract.DuplicateDefaultEdgeRejected.class,
                    () -> WorkflowDefinitionContract.validate(duplicate));
            assertEquals(4, rejected.edgeIndex());
        }
    }

    @Test
    void waitTimeoutsAreValidatedAtTheNodeBeforeRuntimeConversion() {
        var parser = new WorkflowParser();
        var validator = new WorkflowDraftValidator();
        for (String type : List.of("human_input", "menu", "async_task")) {
            var wait = new LinkedHashMap<String, Object>(Map.of("id", "wait", "type", type));
            if (type.equals("menu")) {
                wait.put("actions", List.of(Map.of("id", "ok", "label", "确认", "to", "end")));
            }
            var definition = Map.<String, Object>of("entry", "wait", "nodes",
                    List.of(wait, Map.of("id", "end", "type", "end")),
                    "edges", List.of(Map.of("from", "wait", "to", "end")));
            assertNull(parser.parse("flow", definition).nodes().getFirst().timeoutSeconds());
            for (Number value : List.of(1, new BigDecimal("120.0"), Integer.MAX_VALUE)) {
                wait.put("timeout_seconds", value);
                assertEquals(value.intValue(), parser.parse("flow", definition).nodes().getFirst().timeoutSeconds());
            }
            for (Object invalid : List.of(new BigDecimal("1.5"), 0, -1, 2147483648L, "120")) {
                wait.put("timeout_seconds", invalid);
                var problem = validator.validate(definition).stream()
                        .filter(candidate -> "WF_NODE_TIMEOUT".equals(candidate.code())).findFirst().orElseThrow();
                assertEquals("node:wait", problem.objectRef());
                assertEquals("nodes[0].timeout_seconds", problem.fieldPath());
                assertThrows(ApiException.class, () -> parser.parse("flow", definition));
            }
        }
    }

    @Test
    void retainsOptionalInputSchemaForEachToolAlias() {
        var schema = Map.<String, Object>of("properties", Map.of("expression", Map.of("enum", List.of("1+2"))));
        var definition = Map.<String, Object>of("meta", Map.of("tools", List.of(
                Map.of("name", "default", "requirement", "calculator"),
                Map.of("name", "empty", "requirement", "calculator", "input_schema", Map.of()),
                Map.of("name", "restricted", "requirement", "calculator", "input_schema", schema)),
                "capability_requirements", List.of(Map.of("slot", "calculator", "type", "tool",
                        "capability_id", "calculate_expression", "version_constraint", "*"))), "nodes", List.of());
        WorkflowDefinitionContract.validate(definition);
        assertEquals(Map.of(
                "default", new WorkflowDefinitionContract.ToolDeclaration("calculator", Optional.empty()),
                "empty", new WorkflowDefinitionContract.ToolDeclaration("calculator", Optional.of(Map.of())),
                "restricted", new WorkflowDefinitionContract.ToolDeclaration("calculator", Optional.of(schema))),
                WorkflowDefinitionContract.tools(definition));
    }

    @Test
    void rejectsNonObjectToolInputSchemasBeforePublication() {
        var tool = new LinkedHashMap<String, Object>(Map.of("name", "calculate", "requirement", "calculator"));
        var definition = Map.<String, Object>of("meta", Map.of("tools", List.of(tool),
                "capability_requirements", List.of(Map.of("slot", "calculator", "type", "tool",
                        "capability_id", "calculate_expression", "version_constraint", "*"))), "nodes", List.of());
        for (Object schema : List.of("{}", List.of(), false, 42)) {
            tool.put("input_schema", schema);
            assertThrows(IllegalArgumentException.class, () -> WorkflowDefinitionContract.validate(definition));
        }
        tool.put("input_schema", null);
        assertThrows(IllegalArgumentException.class, () -> WorkflowDefinitionContract.validate(definition));
    }

    @Test
    void validatesHumanResponseDestinationBeforePublication() {
        for (String target : List.of("state", "extracted", "state.confirmation", "extracted.requirements")) {
            WorkflowDefinitionContract.validate(Map.of("nodes", List.of(Map.of(
                    "id", "confirm", "type", "human_input", "result_to", target))));
        }
        for (String target : List.of("confirmation", "state.nested.value", "state\\x", "state.", "state.1value")) {
            assertThrows(IllegalArgumentException.class, () -> WorkflowDefinitionContract.validate(
                    Map.of("nodes", List.of(Map.of("id", "confirm", "type", "human_input", "result_to", target)))), target);
        }
    }

    @Test
    void acceptsCanonicalPublishedPythonAndJavascriptResources() {
        Map<String, Object> definition = definition(
                "scripts/jobs/run.py", "print('ok')\n".getBytes(StandardCharsets.UTF_8));

        WorkflowDefinitionContract.validate(definition);

        var resource = WorkflowDefinitionContract.resources(definition)
                .get("scripts/jobs/run.py");
        assertEquals("scripts/jobs/run.py", resource.path());
        assertEquals(sha256("print('ok')\n".getBytes(StandardCharsets.UTF_8)),
                resource.sha256());

        Map<String, Object> javascript = definition(
                "scripts/run.js", "console.log('ok');\n".getBytes(StandardCharsets.UTF_8));
        WorkflowDefinitionContract.validate(javascript);
    }

    @Test
    void rejectsTraversalAbsoluteUnsupportedDuplicateAndUnpublishedResources() {
        byte[] content = "print('ok')\n".getBytes(StandardCharsets.UTF_8);
        for (String path : List.of(
                "/scripts/run.py", "C:/scripts/run.py", "scripts/../run.py",
                "scripts\\run.py", "scripts/run.sh", "run.py")) {
            assertThrows(IllegalArgumentException.class,
                    () -> WorkflowDefinitionContract.validate(definition(path, content)), path);
        }

        Map<String, Object> base = definition("scripts/run.py", content);
        Map<String, Object> duplicate = Map.of(
                "nodes", base.get("nodes"),
                "resources", List.of(resource("scripts/run.py", content),
                        resource("scripts/run.py", content)));
        assertThrows(IllegalArgumentException.class,
                () -> WorkflowDefinitionContract.validate(duplicate));

        assertThrows(IllegalArgumentException.class,
                () -> WorkflowDefinitionContract.validate(Map.of(
                        "nodes", List.of(Map.of(
                                "id", "script", "type", "script",
                                "args", Map.of("script", "scripts/missing.py"))),
                        "resources", List.of())));
    }

    @Test
    void rejectsNonCanonicalBase64WrongDigestAndAcceptsExpandedFileBudget() {
        byte[] content = "print('ok')\n".getBytes(StandardCharsets.UTF_8);
        Map<String, Object> valid = resource("scripts/run.py", content);
        assertThrows(IllegalArgumentException.class,
                () -> WorkflowDefinitionContract.resources(Map.of(
                        "resources", List.of(Map.of(
                                "path", valid.get("path"),
                                "content_base64", valid.get("content_base64") + "\n",
                                "sha256", valid.get("sha256"))))));
        assertThrows(IllegalArgumentException.class,
                () -> WorkflowDefinitionContract.resources(Map.of(
                        "resources", List.of(Map.of(
                                "path", valid.get("path"),
                                "content_base64", valid.get("content_base64"),
                                "sha256", "0".repeat(64))))));

        byte[] oversized = new byte[1024 * 1024 + 1];
        assertEquals(1,WorkflowDefinitionContract.resources(Map.of(
                "resources",List.of(resource("scripts/large.py",oversized)))).size());

        byte[] oneMiB = new byte[1024 * 1024];
        assertEquals(5,WorkflowDefinitionContract.resources(Map.of("resources",List.of(
                resource("scripts/one.py",oneMiB),resource("scripts/two.py",oneMiB),resource("scripts/three.py",oneMiB),
                resource("scripts/four.py",oneMiB),resource("scripts/five.py",oneMiB)))).size());
    }

    @Test
    void rejectsResourceCountBeforeDecodingContents() {
        var resources = java.util.stream.IntStream.range(0, com.skillforge.execution.ExecutionLimits.MAX_FILES+1)
                .mapToObj(index -> resource("scripts/" + index + ".py", new byte[0])).toList();
        assertEquals("脚本资源最多 2048 个", assertThrows(IllegalArgumentException.class,
                () -> WorkflowDefinitionContract.resources(Map.of("resources", resources))).getMessage());
    }

    private static Map<String, Object> definition(String path, byte[] content) {
        return Map.of(
                "nodes", List.of(Map.of(
                        "id", "script", "type", "script",
                        "args", Map.of("script", path))),
                "resources", List.of(resource(path, content)));
    }

    private static Map<String, Object> resource(String path, byte[] content) {
        return Map.of(
                "path", path,
                "content_base64", Base64.getEncoder().encodeToString(content),
                "sha256", sha256(content));
    }

    private static String sha256(byte[] content) {
        try {
            return HexFormat.of().formatHex(
                    MessageDigest.getInstance("SHA-256").digest(content));
        } catch (Exception impossible) {
            throw new AssertionError(impossible);
        }
    }
}
