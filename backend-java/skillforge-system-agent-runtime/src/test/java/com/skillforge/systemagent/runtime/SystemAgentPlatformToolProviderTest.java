package com.skillforge.systemagent.runtime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.skillforge.core.billing.budget.AuxiliaryModelBudgets;
import com.skillforge.core.billing.invocation.ExternalInvocationGuard;
import com.skillforge.core.billing.invocation.ExternalInvocationLedger;
import com.skillforge.core.capability.connector.JsonQueryToolHandler;
import com.skillforge.core.capability.connector.PlatformToolHandler;
import com.skillforge.runtime.api.AgentId;
import com.skillforge.runtime.api.CapabilityRef;
import com.skillforge.runtime.api.CapabilityType;
import com.skillforge.runtime.api.EndUserId;
import com.skillforge.runtime.api.InputId;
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
import com.skillforge.runtime.api.port.IdempotencyKey;
import com.skillforge.runtime.api.port.PortalCallKind;
import com.skillforge.runtime.api.port.RunIdentity;
import com.skillforge.runtime.api.port.SessionOwner;
import com.skillforge.runtime.api.port.ToolPortal.FrozenToolTarget;
import com.skillforge.runtime.api.port.ToolPortal.ToolBinding;
import com.skillforge.runtime.api.port.ToolPortal.ToolCall;
import com.skillforge.runtime.api.port.ToolPortal.ToolConfirmationPolicy;
import com.skillforge.runtime.api.port.ToolPortal.ToolHandle;
import com.skillforge.runtime.api.port.ToolPortal.ToolOutcome;
import com.skillforge.runtime.api.port.VerifiedIdentity;
import com.skillforge.runtime.session.spi.ExecutionStore;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.ObjectProvider;

class SystemAgentPlatformToolProviderTest {
    @Test
    @SuppressWarnings("unchecked")
    void nativeJsonArgumentsKeepDecimalsIntegersAndStringsThroughTheRealHandler() throws Exception {
        var handler = spy(new JsonQueryToolHandler(new ObjectMapper()));
        ObjectProvider<PlatformToolHandler> handlers = mock(ObjectProvider.class);
        when(handlers.stream()).thenAnswer(ignored -> Stream.of(handler));
        var ledger = mock(ExternalInvocationLedger.class);
        when(ledger.startAuxiliary(anyString(), any(), any(Instant.class))).thenReturn(true);
        when(ledger.finish(anyString(), anyString(), any(), any(), any(), any(Instant.class))).thenReturn(true);
        var provider = new SystemAgentPlatformToolProvider(handlers,
                new ExternalInvocationGuard(ledger, mock(AuxiliaryModelBudgets.class)));
        var tenant = new TenantId(SystemAgentRuntimeContracts.TENANT_ID);
        var owner = SessionOwner.user(new SessionRef(tenant, "system-agent:decimal"), new AgentId("11"), new EndUserId(1));
        var input = new InputId("decimal-input");
        var principal = new PrincipalRef.SystemPrincipal(tenant, SystemAgentRuntimeContracts.SYSTEM_PRINCIPAL_ID);
        var identity = new RunIdentity(owner, owner.target().requireAgent(), input,
                new RunRef(tenant, "system-agent-run:decimal"), new TraceEnvelope("trace", "span", input, Optional.empty()),
                new ResultRef("identity"), new RunRequester.System(principal), Optional.empty(), new RunOriginRef(tenant, "decimal"));
        var actor = new VerifiedIdentity(principal, owner, Set.of("sessions.write"), 1, new ResultRef("verified"));
        var target = new FrozenToolTarget(new ToolHandle("tool:json-query"), new CapabilityRef(CapabilityType.TOOL, "json-query", "v1"),
                "deployment", 1, new TypedPayload("json-schema", "{}"), new TypedPayload("json-schema", "{}"),
                ToolEffect.READ_ONLY, true, Duration.ofSeconds(5), true, ToolConfirmationPolicy.NEVER,
                Set.of(), Set.of("platform_handler:json_query"), false);
        var arguments = new TypedPayload("application/json", """
                {"value":{"amount":999.9999999999999999,"nested":{"amount":1000.0000000000000001},
                "count":7,"label":"999.9999999999999999"},"pointer":""}
                """);
        var receipt = RegisteredProviderFixture.create(identity, actor, ExecutionStore.Kind.TOOL,
                PortalCallKind.TOOL_INVOKE, target.handle().value(), arguments);
        var binding = new ToolBinding(ToolBinding.ProviderType.PLATFORM, "json_query", "json_query");
        var call = new ToolCall(receipt.context(), binding, target, arguments, new IdempotencyKey("decimal-call"));

        var result = assertInstanceOf(ToolOutcome.Succeeded.class,
                provider.invokeRegistered(receipt.registered(), receipt.prepared(), call, () -> true));
        ArgumentCaptor<Map<String, Object>> captured = ArgumentCaptor.forClass(Map.class);
        verify(handler).execute(captured.capture(), any());
        var value = (Map<?, ?>) captured.getValue().get("value");
        assertEquals(0, new BigDecimal("999.9999999999999999")
                .compareTo(assertInstanceOf(BigDecimal.class, value.get("amount"))));
        assertEquals(0, new BigDecimal("1000.0000000000000001")
                .compareTo(assertInstanceOf(BigDecimal.class, ((Map<?, ?>) value.get("nested")).get("amount"))));
        assertEquals(7, assertInstanceOf(Integer.class, value.get("count")));
        assertEquals("999.9999999999999999", value.get("label"));
        var body = new ObjectMapper().enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
                .readTree(result.observation().canonicalJson()).path("structuredContent");
        assertTrue(body.path("success").booleanValue());
        assertTrue(body.path("found").booleanValue());
        assertEquals(0, new BigDecimal("999.9999999999999999").compareTo(body.path("value").path("amount").decimalValue()));
        assertEquals(0, new BigDecimal("1000.0000000000000001").compareTo(body.path("value").path("nested").path("amount").decimalValue()));
        assertTrue(body.path("value").path("count").isIntegralNumber());
        assertEquals(7, body.path("value").path("count").intValue());
        assertTrue(body.path("value").path("label").isTextual());
        assertEquals("999.9999999999999999", body.path("value").path("label").textValue());
    }

    @Test
    @SuppressWarnings("unchecked")
    void deniedCallNeverExecutesTheHandlerOrStartsTheLedger() {
        var handler = spy(new JsonQueryToolHandler(new ObjectMapper()));
        ObjectProvider<PlatformToolHandler> handlers = mock(ObjectProvider.class);
        when(handlers.stream()).thenAnswer(ignored -> Stream.of(handler));
        var ledger = mock(ExternalInvocationLedger.class);
        var provider = new SystemAgentPlatformToolProvider(handlers,
                new ExternalInvocationGuard(ledger, mock(AuxiliaryModelBudgets.class)));
        var tenant = new TenantId(SystemAgentRuntimeContracts.TENANT_ID);
        var owner = SessionOwner.user(new SessionRef(tenant, "system-agent:denied"), new AgentId("11"), new EndUserId(1));
        var input = new InputId("denied-input");
        var principal = new PrincipalRef.SystemPrincipal(tenant, SystemAgentRuntimeContracts.SYSTEM_PRINCIPAL_ID);
        var identity = new RunIdentity(owner, owner.target().requireAgent(), input,
                new RunRef(tenant, "system-agent-run:denied"), new TraceEnvelope("trace", "span", input, Optional.empty()),
                new ResultRef("identity"), new RunRequester.System(principal), Optional.empty(), new RunOriginRef(tenant, "denied"));
        var actor = new VerifiedIdentity(principal, owner, Set.of("sessions.write"), 1, new ResultRef("verified"));
        var target = new FrozenToolTarget(new ToolHandle("tool:json-query"), new CapabilityRef(CapabilityType.TOOL, "json-query", "v1"),
                "deployment", 1, new TypedPayload("json-schema", "{}"), new TypedPayload("json-schema", "{}"),
                ToolEffect.READ_ONLY, true, Duration.ofSeconds(5), true, ToolConfirmationPolicy.NEVER,
                Set.of(), Set.of("platform_handler:json_query"), false);
        var arguments = new TypedPayload("application/json", "{\"value\":999.9999999999999999,\"pointer\":\"\"}");
        var receipt = RegisteredProviderFixture.create(identity, actor, ExecutionStore.Kind.TOOL,
                PortalCallKind.TOOL_INVOKE, target.handle().value(), arguments);
        var binding = new ToolBinding(ToolBinding.ProviderType.PLATFORM, "json_query", "json_query");
        var call = new ToolCall(receipt.context(), binding, target, arguments, new IdempotencyKey("denied-call"));

        var result = assertInstanceOf(ToolOutcome.Failed.class,
                provider.invokeRegistered(receipt.registered(), receipt.prepared(), call, () -> false));
        assertEquals("tool_policy_denied", result.failure().reasonCode());
        verify(handler, never()).execute(any(), any());
        verifyNoInteractions(ledger);
    }
}
