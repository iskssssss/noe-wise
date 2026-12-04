package com.skillforge.institution.workflowtest;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.skillforge.common.context.TenantContext;
import com.skillforge.core.foundation.access.FoundationAccess;
import com.skillforge.core.foundation.workflowtest.WorkflowTestIsolation;
import com.skillforge.core.foundation.workflowtest.WorkflowTestRegistry;
import com.skillforge.institution.runtime.AgentRuntimeRunControls;
import com.skillforge.runtime.api.RunRef;
import com.skillforge.runtime.api.RunStatus;
import com.skillforge.runtime.api.TenantId;
import com.skillforge.runtime.api.port.RunIdentity;
import com.skillforge.runtime.session.spi.ExecutionStore;
import com.skillforge.runtime.starter.AgentRuntimeProperties;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.PlatformTransactionManager;

class WorkflowTestSessionServiceTest {
    private final WorkflowTestRegistry tests = mock(WorkflowTestRegistry.class);
    private final WorkflowTestIsolation isolation = mock(WorkflowTestIsolation.class);
    private final FoundationAccess access = mock(FoundationAccess.class);
    private final ExecutionStore store = mock(ExecutionStore.class);
    @SuppressWarnings("unchecked")
    private final ObjectProvider<AgentRuntimeRunControls> controls = mock(ObjectProvider.class);
    @SuppressWarnings("unchecked")
    private final ObjectProvider<WorkflowTestCancellation> cancellation = mock(ObjectProvider.class);
    private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
    private final RunRef runRef = new RunRef(new TenantId("17"), "run:workflow-test:41");
    private final WorkflowTestSessionService service = new WorkflowTestSessionService(
            tests, isolation, access, null, null, null, null, null, null, null, null, null, null, store, controls,
            new ObjectMapper(), new AgentRuntimeProperties(), transactions, cancellation, null);

    @AfterEach void clear() { TenantContext.clear(); }

    @Test
    void testWithoutAnAcceptedRunRemainsReady() {
        var test = snapshot("ready");
        when(tests.find(17, 41)).thenReturn(test);
        when(store.load(runRef)).thenReturn(Optional.empty());

        var receipt = service.get("41");

        assertEquals("ready", receipt.status());
        assertEquals("open", receipt.closeStatus());
        assertNull(receipt.runId());
        assertNull(receipt.runStatus());
        assertNull(receipt.blockingReason());
        verify(isolation).requireMember(test);
        verifyNoInteractions(controls, cancellation, transactions);
    }

    @ParameterizedTest
    @CsvSource({
            "READY,QUEUED,running,queued",
            "AWAITING_RESULT,RUNNING,running,running",
            "WAITING,SUSPENDED,waiting,suspended",
            "UNCERTAIN,SUSPENDED,uncertain,suspended",
            "FINISHED,COMPLETED,completed,completed",
            "FINISHED,FAILED,failed,failed",
            "FINISHED,CANCELLED,cancelled,cancelled"
    })
    void getProjectsTheOriginalRunWithoutStartingOrResumingIt(
            ExecutionStore.Phase phase, RunStatus runStatus, String expectedStatus, String expectedRunStatus) {
        var test = snapshot("ready");
        when(tests.find(17, 41)).thenReturn(test);
        var run = run(phase, runStatus);
        when(store.load(runRef)).thenReturn(Optional.of(run));

        var first = service.get("41");
        var second = service.get("41");

        assertEquals(first, second);
        assertEquals(expectedStatus, first.status());
        assertEquals(expectedRunStatus, first.runStatus());
        assertEquals(runRef.runId(), first.runId());
        assertEquals("open", first.closeStatus());
        assertEquals(phase == ExecutionStore.Phase.UNCERTAIN
                ? "执行结果尚未确认。请查看执行追踪核实原调用，不要重复发起测试。" : null, first.blockingReason());
        verify(tests, times(2)).find(17, 41);
        verify(isolation, times(2)).requireMember(test);
        verify(store, times(2)).load(runRef);
        verifyNoMoreInteractions(tests, isolation, store);
        verifyNoInteractions(controls, cancellation, transactions);
    }

    @ParameterizedTest
    @CsvSource({
            "closed,WAITING,SUSPENDED,closed,closed",
            "closed,UNCERTAIN,SUSPENDED,closed,closed",
            "closed,FINISHED,COMPLETED,closed,closed",
            "closing,WAITING,SUSPENDED,cancelling,cancelling",
            "closing,UNCERTAIN,SUSPENDED,cancelling,cancelling",
            "closing,FINISHED,COMPLETED,cancelling,cancelling"
    })
    void closeLifecycleTakesPrecedenceOverRunProjection(String lifecycle, ExecutionStore.Phase phase,
            RunStatus runStatus, String expectedStatus, String expectedCloseStatus) {
        var test = snapshot(lifecycle);
        when(access.currentSubject()).thenReturn(new FoundationAccess.Subject(false, "17", "29"));
        when(tests.byRequest(17, 29, "request")).thenReturn(test);
        var run = run(phase, runStatus);
        when(store.load(runRef)).thenReturn(Optional.of(run));

        var receipt = service.byRequest("request");

        assertEquals(expectedStatus, receipt.status());
        assertEquals(expectedCloseStatus, receipt.closeStatus());
        assertEquals(runStatus.name().toLowerCase(java.util.Locale.ROOT), receipt.runStatus());
        assertEquals("closing".equals(lifecycle) ? "等待原执行、未知结果或取消清理收敛" : null, receipt.blockingReason());
        verifyNoInteractions(controls, cancellation, transactions);
    }

    private WorkflowTestRegistry.Snapshot snapshot(String status) {
        TenantContext.setTenantId("17");
        var now = Instant.now();
        return new WorkflowTestRegistry.Snapshot(41L, 17L, 29L, "request", "fingerprint",
                "draft", 31L, "flow", 1L, null, "source-hash", 42L, 43L, 44L, 45L, 46L, 1L,
                47L, 48L, "session", "workflow-test:41", "校验订单", Map.of(), 4, 8, 8, 16000L, 120L,
                status, now.plusSeconds(1800), now, now, "closed".equals(status) ? now : null);
    }

    private ExecutionStore.Run run(ExecutionStore.Phase phase, RunStatus status) {
        var identity = mock(RunIdentity.class);
        when(identity.runRef()).thenReturn(runRef);
        var run = mock(ExecutionStore.Run.class);
        when(run.identity()).thenReturn(identity);
        when(run.phase()).thenReturn(phase);
        when(run.status()).thenReturn(status);
        return run;
    }
}
