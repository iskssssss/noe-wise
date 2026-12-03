package com.skillforge.institution.runtime;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.skillforge.core.workflow.execution.WorkflowParser;
import com.skillforge.core.workflow.execution.node.NodeCallIdentity;
import com.skillforge.core.workflow.execution.node.NodeExecutionContext;
import com.skillforge.core.workflow.integration.runtime.workflow.JdbcWorkflowBindings;
import com.skillforge.core.workflow.runtime.SdkWorkflowPortal;
import com.skillforge.core.workflow.runtime.WorkflowNodeSource;
import com.skillforge.core.workflow.runtime.WorkflowRuntimeBindings;
import com.skillforge.runtime.adapter.jdbc.model.JdbcModelBindings;
import com.skillforge.runtime.adapter.jdbc.session.JdbcSessionPreparations;
import com.skillforge.runtime.adapter.jdbc.identity.KnowledgePolicyResource;
import com.skillforge.runtime.adapter.jdbc.identity.SessionPolicyResource;
import com.skillforge.runtime.api.AgentId;
import com.skillforge.runtime.api.CapabilityRef;
import com.skillforge.runtime.api.CapabilityType;
import com.skillforge.runtime.api.EndUserId;
import com.skillforge.runtime.api.ExecutionRef;
import com.skillforge.runtime.api.InputId;
import com.skillforge.runtime.api.KnowledgeOperation;
import com.skillforge.runtime.api.KnowledgeOperatorType;
import com.skillforge.runtime.api.KnowledgeSourceVersion;
import com.skillforge.runtime.api.PrincipalRef;
import com.skillforge.runtime.api.ResultRef;
import com.skillforge.runtime.api.RunOriginRef;
import com.skillforge.runtime.api.RunRef;
import com.skillforge.runtime.api.RunRequester;
import com.skillforge.runtime.api.SessionRef;
import com.skillforge.runtime.api.TenantId;
import com.skillforge.runtime.api.ToolEffect;
import com.skillforge.runtime.api.TraceEnvelope;
import com.skillforge.runtime.api.TypedPayload;
import com.skillforge.runtime.api.port.CapabilitySnapshotRef;
import com.skillforge.runtime.api.port.IdempotencyKey;
import com.skillforge.runtime.api.port.ActionRef;
import com.skillforge.runtime.api.port.KnowledgePortal.FrozenKnowledgeTarget;
import com.skillforge.runtime.api.port.KnowledgePortal.KnowledgeHandle;
import com.skillforge.runtime.api.port.ExecutionBudgetPort;
import com.skillforge.runtime.api.port.ExecutionLedgerPort.ExecutionRecord;
import com.skillforge.runtime.api.port.ModelPort.*;
import com.skillforge.runtime.api.port.PortalCallKind;
import com.skillforge.runtime.api.port.RunIdentity;
import com.skillforge.runtime.api.port.SessionOwner;
import com.skillforge.runtime.api.port.VerifiedIdentity;
import com.skillforge.runtime.api.port.ToolPortal.FrozenToolTarget;
import com.skillforge.runtime.api.port.ToolPortal.ToolBinding;
import com.skillforge.runtime.api.port.ToolPortal.ToolConfirmationPolicy;
import com.skillforge.runtime.api.port.ToolPortal.ToolHandle;
import com.skillforge.runtime.api.port.WorkflowNodeCallIdentity;
import com.skillforge.runtime.api.port.WorkflowPortal.FrozenWorkflowTarget;
import com.skillforge.runtime.api.port.WorkflowPortal.WorkflowHandle;
import com.skillforge.runtime.json.CodecLimits;
import com.skillforge.runtime.session.AgentExecutionCodec;
import com.skillforge.runtime.session.SessionRuntimePayloads;
import com.skillforge.runtime.session.WorkflowNodeProgram;
import com.skillforge.runtime.session.spi.ExecutionStore;
import com.skillforge.runtime.session.spi.SessionTokenCounter;
import com.skillforge.runtime.session.spi.SessionPreparations;
import com.skillforge.runtime.session.spi.SessionAdmissionFacts;
import com.skillforge.runtime.session.spi.SessionContextPolicy;
import com.skillforge.runtime.session.spi.SessionPrompt;
import com.skillforge.runtime.starter.AgentRuntimeModelConfiguration;
import com.skillforge.runtime.starter.AgentRuntimePayloadValidation;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalDouble;
import java.util.OptionalInt;
import java.util.Set;
import org.apache.ibatis.session.SqlSession;
import org.junit.jupiter.api.Test;
import org.mockito.MockedStatic;

class WorkflowNodeRequestsTest {
    @Test
    void knowledgeEvidenceNumbersKeepTheSameModelRequestAfterCheckpointRestore() throws Exception {
        try (var fixture = new ModelFixture()) {
            var frozen = fixture.requests.freeze(fixture.source(1.0d), fixture.base.profile, Optional.empty());
            var admission = fixture.base.admission(frozen);
            var restored = fixture.requests.read(admission.configurationMaterials().getFirst());

            assertDoesNotThrow(() -> fixture.requests.verifyBorrowed(fixture.base.sql, fixture.base.parent,
                    fixture.source(BigInteger.ONE), admission), "知识结果 relevance 1.0 经 checkpoint 恢复为 1 后仍应准入 LLM");
            assertEquals(restored, fixture.requests.rebuildBorrowed(fixture.base.sql,
                    fixture.source(BigInteger.ONE), restored));
            var data = fixture.modelData(restored).path("variables").path("state.policy.items").get(0);
            assertEquals(0, BigDecimal.ONE.compareTo(data.path("relevance").decimalValue()));
            assertEquals("门店政策：满800元须主管确认", data.path("content").asText());
        }
    }

    @Test
    void modelDataPreservesFractionalPrecisionAndNumericStringsAcrossRestore() throws Exception {
        try (var fixture = new ModelFixture()) {
            for (Object value : List.of(1.25d, "1", new BigDecimal("0.12345678901234567890123456789"))) {
                Object restoredValue = value instanceof Double ? new BigDecimal("1.25") : value;
                var frozen = fixture.requests.freeze(fixture.source(value), fixture.base.profile, Optional.empty());
                var admission = fixture.base.admission(frozen);
                assertDoesNotThrow(() -> fixture.requests.verifyBorrowed(fixture.base.sql, fixture.base.parent,
                        fixture.source(restoredValue), admission));
                var actual = fixture.modelData(frozen).path("variables").path("state.policy.items").get(0).path("relevance");
                if (value instanceof String text) assertEquals(text, actual.textValue());
                else assertEquals(0, new BigDecimal(value.toString()).compareTo(actual.decimalValue()));
            }
        }
    }

    @Test
    void modelAdmissionStillRejectsChangedNumbersAndNumberTypes() throws Exception {
        try (var fixture = new ModelFixture()) {
            var frozen = fixture.requests.freeze(fixture.source(BigInteger.ONE), fixture.base.profile, Optional.empty());
            var admission = fixture.base.admission(frozen);
            for (Object changed : List.of(BigInteger.TWO, "1")) {
                var failure = assertThrows(ExecutionStore.Rejection.class, () -> fixture.requests.verifyBorrowed(
                        fixture.base.sql, fixture.base.parent, fixture.source(changed), admission));
                assertEquals("workflow_node_request_rejected", failure.getMessage());
            }
        }
    }

    @Test
    void frozenKnowledgeRequestAuthorizesTheChildRunAndKeepsOriginalSourceBindings() throws Exception {
        var fixture = new Fixture();
        var definition = Map.<String, Object>of("entry", "validate", "meta", Map.of("capability_requirements",
                List.of(Map.of("slot", "policy", "type", "knowledge_source", "required", true,
                        "capability_id", "policy", "version_constraint", "*"))),
                "nodes", List.of(Map.of("id", "validate", "type", "knowledge_query", "requirement", "policy",
                        "query", "库存规则 ${state.product}", "result_to", "state.policy", "budget", Map.of(
                                "max_sources", 1, "max_items", 3, "max_tokens", 1000,
                                "max_characters", 4000, "timeout_ms", 2000))), "edges", List.of());
        var target = new FrozenKnowledgeTarget(new KnowledgeHandle("knowledge:workflow:policy"),
                new CapabilityRef(CapabilityType.KNOWLEDGE_SOURCE, "policy", "v1"), "source", 2,
                Set.of(new KnowledgeSourceVersion("source", "published-1")),
                Set.of(KnowledgeOperatorType.KEYWORD), Duration.ofSeconds(2));
        var bindings = new WorkflowRuntimeBindings(List.of(),
                List.of(new WorkflowRuntimeBindings.KnowledgeSlot("policy", target)), List.of(), List.of());
        var workflowTarget = fixture.inputs.target();
        var binding = new JdbcWorkflowBindings.Binding(workflowTarget, "workflow",
                fixture.json.writeValueAsString(definition), "{}", Optional.empty(), "{}", "{}",
                fixture.json.writeValueAsString(bindings));
        var inputs = new SdkWorkflowPortal.NodeInputs(workflowTarget, fixture.inputs.snapshot(),
                new TypedPayload("application/json", "{}"), List.of(), Optional.empty(), binding);
        var workflow = new WorkflowParser().parse("workflow", definition);
        var context = new NodeExecutionContext(workflow, workflow.nodes().getFirst(), Map.of(),
                Map.of("product", "办公桌"), Map.of(), "", List.of(), "instance", fixture.tenant.value(),
                List.of(), fixture.node.executionRef().executionId(), null, fixture.owner.sessionRef().sessionId(),
                Map.of(), null, new NodeCallIdentity(fixture.node.executionRef().executionId(),
                        fixture.node.nodeId(), fixture.node.visit(), fixture.node.call()));
        when(fixture.execution.createdAt()).thenReturn(Instant.parse("2026-11-29T00:00:00Z"));
        var source = new WorkflowNodeSource.Source(fixture.execution, fixture.node, inputs, context);
        var frozen = fixture.requests.freeze(source, fixture.profile, Optional.empty());
        var restored = fixture.requests.read(fixture.requests.encode(frozen));
        assertEquals(frozen, restored);
        assertEquals(restored, fixture.requests.rebuildBorrowed(fixture.sql, source, restored));

        var call = fixture.codec.decodeKnowledgeRequest(restored.request().content());
        var child = WorkflowNodeSource.runIdentity(frozen.node());
        var action = new ActionRef(fixture.tenant, "knowledge-action");
        var resource = KnowledgePolicyResource.dispatch(child, call.snapshot(), call.target(), call.request(),
                call.sourceEventId(), new IdempotencyKey(action.actionId()), action,
                restored.request().reference(), AgentExecutionCodec.digest(restored.request().content().canonicalJson()));

        assertEquals(Optional.of(fixture.owner), KnowledgePolicyResource.owner("knowledge.execute", resource));
        assertEquals(Optional.of(new SessionPolicyResource.ExecutionTarget(child.runRef(), child.agentId())),
                KnowledgePolicyResource.executionTarget("knowledge.execute", resource));
        assertNotEquals(fixture.identity.causationInputId(), child.causationInputId());
        assertEquals(child.causationInputId(), call.snapshot().inputId());
        assertEquals(inputs.snapshot().snapshotId(), call.snapshot().snapshotId());
        assertEquals(inputs.snapshot().generation(), call.snapshot().generation());
        assertEquals(inputs.snapshot().sessionRef(), call.snapshot().sessionRef());
        assertEquals(fixture.input, inputs.snapshot().inputId(), "父工作流原快照保持原输入身份");
        assertEquals(fixture.identity.trace().rootInputId(), call.request().trace().rootInputId());
        assertEquals(child.trace(), call.request().trace());
        assertEquals(target, call.target());
        assertEquals(target.sourceVersions(), call.request().allowedSourceVersions());
        assertEquals(target.allowedOperators(), call.request().allowedOperators());
        assertEquals(new KnowledgeOperation.Search("库存规则 办公桌"), call.request().operation());
    }

    @Test
    void equivalentNumbersFromLiveOutputAndCheckpointKeepTheSameFrozenRequest() throws Exception {
        var fixture = new Fixture();
        var frozen = fixture.requests.freeze(fixture.source(1.0d), fixture.profile, Optional.empty());
        var admission = fixture.admission(frozen);
        var stored = fixture.requests.read(admission.configurationMaterials().getFirst());
        var rebuilt = fixture.requests.rebuildBorrowed(fixture.sql, fixture.source(BigInteger.ONE), stored);

        assertEquals(fixture.arguments(stored), fixture.arguments(rebuilt),
                "工具原始结果 1.0 与 checkpoint 中的 1 必须冻结为同一参数");
        assertDoesNotThrow(() -> fixture.requests.verifyBorrowed(
                fixture.sql, fixture.parent, fixture.source(BigInteger.ONE), admission));
    }

    @Test
    void fractionalNumbersAndNumericStringsKeepTheirValuesAcrossRequestRebuild() throws Exception {
        var fixture = new Fixture();
        for (Object value : List.of(1.25d, "1", new BigDecimal("0.12345678901234567890123456789"))) {
            Object checkpointValue = value instanceof Double ? new BigDecimal("1.25") : value;
            var frozen = fixture.requests.freeze(fixture.source(value), fixture.profile, Optional.empty());
            var admission = fixture.admission(frozen);
            var rebuilt = fixture.requests.rebuildBorrowed(fixture.sql, fixture.source(checkpointValue), frozen);

            assertEquals(fixture.arguments(frozen), fixture.arguments(rebuilt));
            var actual = fixture.json.reader().with(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
                    .readTree(fixture.arguments(rebuilt).canonicalJson()).path("value").path("quantity");
            if (value instanceof String text) assertEquals(text, actual.textValue());
            else assertEquals(0, new BigDecimal(value.toString()).compareTo(actual.decimalValue()));
            assertDoesNotThrow(() -> fixture.requests.verifyBorrowed(
                    fixture.sql, fixture.parent, fixture.source(checkpointValue), admission));
        }
    }

    @Test
    void changedNumberOrNumberTypeStillRejectsTheOriginalFrozenRequest() throws Exception {
        var fixture = new Fixture();
        var frozen = fixture.requests.freeze(fixture.source(BigInteger.ONE), fixture.profile, Optional.empty());
        var admission = fixture.admission(frozen);

        for (Object changed : List.of(BigInteger.TWO, "1")) {
            var failure = assertThrows(ExecutionStore.Rejection.class, () -> fixture.requests.verifyBorrowed(
                    fixture.sql, fixture.parent, fixture.source(changed), admission));
            assertEquals("workflow_node_request_rejected", failure.getMessage());
        }
    }

    @Test
    void workflowToolSchemaNarrowsInterpolatedArgumentsAndSurvivesRequestRebuild() throws Exception {
        var constraint = Map.of("type", "object", "properties", Map.of("value", Map.of("type", "object",
                "properties", Map.of("quantity", Map.of("type", "integer", "enum", List.of(1))))));
        var fixture = new Fixture(List.of(Map.of("name", "validate", "requirement", "validator", "input_schema", constraint)),
                "validate", Map.of("value", "${state.query}"));
        var frozen = fixture.requests.freeze(fixture.source(1.0d), fixture.profile, Optional.empty());
        var admission = fixture.admission(frozen);
        var stored = fixture.requests.read(admission.configurationMaterials().getFirst());
        assertEquals(frozen, fixture.requests.rebuildBorrowed(fixture.sql, fixture.source(BigInteger.ONE), stored));
        assertDoesNotThrow(() -> fixture.requests.verifyBorrowed(fixture.sql, fixture.parent,
                fixture.source(BigInteger.ONE), admission));
        assertEquals(fixture.tool, fixture.codec.decodeTool(frozen.request().content()).target(),
                "Workflow 局部约束不能改写冻结 ToolVersion 的目标契约");
        for (Object rejected : List.of(2, "1")) {
            assertEquals("workflow_tool_arguments_rejected", assertThrows(WorkflowNodeRequests.ToolInputRejected.class,
                    () -> fixture.requests.freeze(fixture.source(rejected), fixture.profile, Optional.empty())).getMessage());
            assertEquals("workflow_tool_arguments_rejected", assertThrows(WorkflowNodeRequests.ToolInputRejected.class,
                    () -> fixture.requests.rebuildBorrowed(fixture.sql, fixture.source(rejected), stored)).getMessage());
        }
    }

    @Test
    void emptyWorkflowToolSchemaCannotRelaxTheOriginalToolRequiredFields() throws Exception {
        var declaration = List.<Map<String, Object>>of(Map.of("name", "validate", "requirement", "validator", "input_schema", Map.of()));
        var valid = new Fixture(declaration, "validate", Map.of("value", "${state.query}"));
        assertEquals(valid.tool, valid.codec.decodeTool(valid.requests.freeze(valid.source(2), valid.profile,
                Optional.empty()).request().content()).target());
        var missingRequired = new Fixture(declaration, "validate", Map.of());
        assertEquals("workflow_tool_arguments_rejected", assertThrows(WorkflowNodeRequests.ToolInputRejected.class,
                () -> missingRequired.requests.freeze(missingRequired.source(2), missingRequired.profile, Optional.empty())).getMessage());
    }

    @Test
    void workflowToolDecimalBoundsRemainExactDuringAdmissionAndRebuild() throws Exception {
        var minimum = new BigDecimal("999.9999999999999998");
        var maximum = new BigDecimal("999.9999999999999999");
        var constraint = Map.of("properties", Map.of("value", Map.of("properties", Map.of(
                "quantity", Map.of("type", "number", "minimum", minimum, "maximum", maximum)))));
        var fixture = new Fixture(List.of(Map.of("name", "validate", "requirement", "validator", "input_schema", constraint)),
                "validate", Map.of("value", "${state.query}"));
        for (var accepted : List.of(minimum, maximum)) {
            var frozen = fixture.requests.freeze(fixture.source(accepted), fixture.profile, Optional.empty());
            var admission = fixture.admission(frozen);
            assertEquals(frozen, fixture.requests.rebuildBorrowed(fixture.sql, fixture.source(accepted),
                    fixture.requests.read(admission.configurationMaterials().getFirst())));
        }
        for (var rejected : List.of(new BigDecimal("999.9999999999999997"), new BigDecimal("1000"))) {
            assertThrows(WorkflowNodeRequests.ToolInputRejected.class,
                    () -> fixture.requests.freeze(fixture.source(rejected), fixture.profile, Optional.empty()));
        }
    }

    @Test
    void toolAliasesSharingOneSlotKeepTheirOwnInputConstraints() throws Exception {
        var declarations = List.<Map<String, Object>>of(
                Map.of("name", "one", "requirement", "validator", "input_schema", Map.of("properties",
                        Map.of("value", Map.of("properties", Map.of("quantity", Map.of("enum", List.of(1))))))),
                Map.of("name", "two", "requirement", "validator", "input_schema", Map.of("properties",
                        Map.of("value", Map.of("properties", Map.of("quantity", Map.of("enum", List.of(2))))))));
        for (int quantity : List.of(1, 2)) {
            var fixture = new Fixture(declarations, quantity == 1 ? "one" : "two", Map.of("value", "${state.query}"));
            var frozen = fixture.requests.freeze(fixture.source(quantity), fixture.profile, Optional.empty());
            assertEquals(quantity, fixture.json.readTree(fixture.arguments(frozen).canonicalJson()).path("value").path("quantity").intValue());
            assertEquals("workflow_tool_arguments_rejected", assertThrows(WorkflowNodeRequests.ToolInputRejected.class,
                    () -> fixture.requests.freeze(fixture.source(3 - quantity), fixture.profile, Optional.empty())).getMessage());
        }
    }

    private static final class ModelFixture implements AutoCloseable {
        final Fixture base = new Fixture();
        final WorkflowNodeRequests requests;
        final SdkWorkflowPortal.NodeInputs inputs;
        final Map<String, Object> definition = Map.of("entry", "validate", "nodes", List.of(Map.of(
                "id", "validate", "type", "llm", "prompt", "根据政策证据回答：${state.policy.items}",
                "extract", List.of("answer"))), "edges", List.of());
        final MockedStatic<JdbcSessionPreparations> preparationStore = mockStatic(JdbcSessionPreparations.class);
        final MockedStatic<JdbcModelBindings> modelStore = mockStatic(JdbcModelBindings.class);

        ModelFixture() throws Exception {
            var target = new FrozenModelTarget(new ModelBindingRef(base.tenant, "binding", 1), "model",
                    new ModelCapabilitySnapshot(Set.of(ResponseFormatKind.TEXT, ResponseFormatKind.JSON_OBJECT), false,
                            false, new ResultRef("model-capability")), Duration.ofSeconds(30), new ResultRef("model-resolution"));
            var strategy = new RequestedModelStrategy("strategy", "1");
            var profile = new SessionPreparations.Profile(base.profile, SessionPreparations.PROFILE_VERSION,
                    SessionPreparations.WORKFLOW_RENDERER_VERSION, SessionAdmissionFacts.ContextKind.RESTRICTED_WORKFLOW,
                    SessionPrompt.single("system", SessionPrompt.Type.HOST, "1", "使用冻结工作流配置"), target.binding(),
                    strategy, new ResponseContract(new ResponseFormat.JsonObject(), EnforcementLevel.STRICT, "node-output"),
                    new GenerationOptions(OptionalInt.of(100), OptionalDouble.empty()), ReasoningPolicy.DISABLED,
                    PortalCallKind.MODEL_GENERATE, new ResultRef("tokenizer"), SessionContextPolicy.defaults(),
                    100_000, 100_000, 0, false, Set.of());
            var model = new JdbcModelBindings.Binding(target, strategy, "https://model.example.test", "encrypted",
                    new JdbcModelBindings.ProviderProfile("custom", "service", "1", "openai", "bearer", "1"), "test-model");
            var profiles = mock(AgentRuntimeModelConfiguration.class);
            var models = mock(JdbcModelBindings.class);
            when(profiles.preparationProfile(base.tenant, base.profile)).thenReturn(Optional.of(profile));
            when(models.findForOwner(target.binding(), base.identity.agentId())).thenReturn(Optional.of(model));
            preparationStore.when(() -> JdbcSessionPreparations.profileBorrowed(base.sql, base.tenant, base.profile))
                    .thenReturn(Optional.of(profile));
            modelStore.when(() -> JdbcModelBindings.findBorrowed(base.sql, target.binding(), base.identity.agentId()))
                    .thenReturn(Optional.of(model));
            var tokenizer = new SessionTokenCounter.Profile(profile.tokenizerProfileRef(), "1", "fixture", "fixture", target,
                    new SessionTokenCounter.RoleCosts(0, 0, 0, 0), 0, 0, 100, 100_000);
            SessionTokenCounter tokens = (reference, actualTarget, messages, tools) -> new SessionTokenCounter.Measurement(
                    tokenizer, messages, Collections.nCopies(messages.size(), 1L), messages.size(), 0, 0, tools, 0);
            var payloads = new AgentRuntimePayloadValidation() {
                @Override public boolean accepts(TypedPayload payload) {
                    new SessionRuntimePayloads().validate(payload, base.limits);
                    return true;
                }
            };
            requests = new WorkflowNodeRequests(base.json, payloads, profiles, models, base.limits,
                    mock(AgentRuntimeWorkflowScripts.class), new WorkflowScriptNodeCodec(base.json, payloads),
                    Clock.fixed(Instant.parse("2026-11-29T00:00:00Z"), ZoneOffset.UTC), tokens);
            var workflowTarget = base.inputs.target();
            var binding = new JdbcWorkflowBindings.Binding(workflowTarget, "workflow", base.json.writeValueAsString(definition),
                    "{}", Optional.empty(), "{}", "{}", base.json.writeValueAsString(
                            new WorkflowRuntimeBindings(List.of(), List.of(), List.of(), List.of())));
            inputs = new SdkWorkflowPortal.NodeInputs(workflowTarget, base.inputs.snapshot(), base.inputs.parameters(),
                    List.of(), Optional.empty(), binding);
        }

        WorkflowNodeSource.Source source(Object relevance) {
            var workflow = new WorkflowParser().parse("workflow", definition);
            var context = new NodeExecutionContext(workflow, workflow.nodes().getFirst(), Map.of(),
                    Map.of("policy", Map.of("items", List.of(Map.of("relevance", relevance,
                            "content", "门店政策：满800元须主管确认")))), Map.of(), "", List.of(), "instance", base.tenant.value(),
                    List.of(), base.node.executionRef().executionId(), null, base.owner.sessionRef().sessionId(), Map.of(), null,
                    new NodeCallIdentity(base.node.executionRef().executionId(), base.node.nodeId(), base.node.visit(), base.node.call()));
            return new WorkflowNodeSource.Source(base.execution, base.node, inputs, context);
        }

        com.fasterxml.jackson.databind.JsonNode modelData(WorkflowNodeRequests.Frozen frozen) throws Exception {
            var message = base.codec.decodeModelRequest(frozen.request().content()).request().messages().stream()
                    .filter(value -> value.messageId().equals("workflow-node-data")).findFirst().orElseThrow();
            return base.json.reader().with(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS).readTree(message.accountingText());
        }

        @Override public void close() { modelStore.close(); preparationStore.close(); }
    }

    private static final class Fixture {
        final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
        final CodecLimits limits = new CodecLimits(100_000, 10_000, 100);
        final AgentExecutionCodec codec = new AgentExecutionCodec(limits);
        final SqlSession sql = mock(SqlSession.class);
        final ExecutionStore.Run parent = mock(ExecutionStore.Run.class);
        final ExecutionRecord execution = mock(ExecutionRecord.class);
        final ResultRef profile = new ResultRef("parent-profile");
        final TenantId tenant = new TenantId("1");
        final SessionOwner owner = SessionOwner.user(new SessionRef(tenant, "session"), new AgentId("agent"), new EndUserId(1));
        final InputId input = new InputId("input");
        final RunIdentity identity = new RunIdentity(owner, new AgentId("agent"), input, new RunRef(tenant, "parent"),
                new TraceEnvelope("trace", "span", input, Optional.empty()), new ResultRef("verification"),
                new RunRequester.EndUser(owner.requireUser()), Optional.empty(), new RunOriginRef(tenant, "input:input"));
        final WorkflowNodeCallIdentity node = new WorkflowNodeCallIdentity(identity, new ExecutionRef(tenant, "execution"), "validate", 1, 1);
        final Map<String, Object> definition;
        final WorkflowNodeRequests requests;
        final SdkWorkflowPortal.NodeInputs inputs;
        final FrozenToolTarget tool;

        Fixture() throws Exception {
            this(List.of(Map.of("name", "validate", "requirement", "validator")), "validate", Map.of("value", "${state.query}"));
        }

        Fixture(List<Map<String, Object>> declarations, String selectedTool, Map<String, Object> arguments) throws Exception {
            definition = Map.of("entry", "validate", "meta", Map.of("tools", declarations,
                    "capability_requirements", List.of(Map.of("slot", "validator", "type", "tool", "required", true,
                            "capability_id", "tool:json_schema_validate", "version_constraint", "*"))),
                    "nodes", List.of(Map.of("id", "validate", "type", "tool", "tool", selectedTool, "args", arguments)), "edges", List.of());
            var payloads = new AgentRuntimePayloadValidation() {
                @Override public boolean accepts(TypedPayload payload) {
                    new SessionRuntimePayloads().validate(payload, limits);
                    return true;
                }
                @Override public boolean accepts(TypedPayload schema, TypedPayload payload) {
                    try {
                        SessionRuntimePayloads.validateAgainstSchema(schema, payload, limits);
                        return true;
                    } catch (IllegalArgumentException rejected) { return false; }
                }
            };
            requests = new WorkflowNodeRequests(json, payloads, mock(AgentRuntimeModelConfiguration.class),
                    mock(JdbcModelBindings.class), limits, mock(AgentRuntimeWorkflowScripts.class),
                    new WorkflowScriptNodeCodec(json, payloads), Clock.systemUTC(), mock(SessionTokenCounter.class));
            tool = new FrozenToolTarget(new ToolHandle("tool:validator"), new CapabilityRef(CapabilityType.TOOL, "validator", "v1"),
                    "deployment", 1, new TypedPayload("json-schema", "{\"type\":\"object\",\"required\":[\"value\"],\"properties\":{\"value\":{}},\"additionalProperties\":false}"),
                    new TypedPayload("json-schema", "{}"), ToolEffect.READ_ONLY, true, Duration.ofSeconds(5), true,
                    ToolConfirmationPolicy.NEVER, Set.of(), Set.of("platform_handler:json_schema_validate"), true);
            var bindings = new WorkflowRuntimeBindings(List.of(new WorkflowRuntimeBindings.ToolSlot("validator", tool,
                    new ToolBinding(ToolBinding.ProviderType.PLATFORM, "json_schema_validate", "json_schema_validate"))), List.of(), List.of(), List.of());
            var target = new FrozenWorkflowTarget(new WorkflowHandle("workflow:root"), "instance", 1,
                    new CapabilityRef(CapabilityType.WORKFLOW, "workflow", "v1"), Duration.ofSeconds(30), 1);
            var binding = new JdbcWorkflowBindings.Binding(target, "workflow", json.writeValueAsString(definition), "{}",
                    Optional.empty(), "{}", "{}", json.writeValueAsString(bindings));
            inputs = new SdkWorkflowPortal.NodeInputs(target, new CapabilitySnapshotRef(owner.sessionRef(), input, "snapshot", 1),
                    new TypedPayload("application/json", "{}"), List.of(), Optional.empty(), binding);
            when(parent.configuration()).thenReturn(profile);
        }

        WorkflowNodeSource.Source source(Object quantity) {
            var workflow = new WorkflowParser().parse("workflow", definition);
            var context = new NodeExecutionContext(workflow, workflow.nodes().getFirst(), Map.of(),
                    Map.of("query", Map.of("id", "N-1", "quantity", quantity)), Map.of(), "", List.of(), "instance", tenant.value(),
                    List.of(), node.executionRef().executionId(), null, owner.sessionRef().sessionId(), Map.of(), null,
                    new NodeCallIdentity(node.executionRef().executionId(), node.nodeId(), node.visit(), node.call()));
            return new WorkflowNodeSource.Source(execution, node, inputs, context);
        }

        ExecutionStore.Admission admission(WorkflowNodeRequests.Frozen frozen) {
            var material = requests.encode(frozen);
            var child = WorkflowNodeSource.runIdentity(node);
            var actor = new VerifiedIdentity(new PrincipalRef.EndUserPrincipal(tenant, owner.requireUser()), owner,
                    Set.of("tool.invoke"), 1, identity.causationIdentityRef());
            var budget = new ExecutionBudgetPort.Registration(child.runRef(), identity.runRef(), ExecutionBudgetPort.Role.MEMBER,
                    new ExecutionBudgetPort.Policy.ObserveOnly(ExecutionBudgetPort.Scenario.STANDARD, "test-policy"));
            return new ExecutionStore.Admission(actor, child, AgentExecutionCodec.digest(material.content().canonicalJson()),
                    material.reference(), frozen.request(), WorkflowNodeProgram.initial(child.runRef()), budget, List.of(), List.of(material));
        }

        TypedPayload arguments(WorkflowNodeRequests.Frozen frozen) {
            return codec.decodeTool(frozen.request().content()).arguments();
        }
    }
}
