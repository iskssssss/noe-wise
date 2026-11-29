package com.skillforge.core.workflow;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.skillforge.core.shared.exception.ApiException;
import com.skillforge.core.workflow.mapper.WorkflowContainerMapper;
import com.skillforge.core.workflow.mapper.WorkflowDefinitionVersionMapper;
import com.skillforge.core.workflow.mapper.WorkflowDraftRevisionMapper;
import com.skillforge.core.workflow.mapper.WorkflowInstanceMapper;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

class WorkflowTestDefinitionServiceTest {
    @Test
    void conditionSyntaxRejectsTestDefinitionBeforeCreatingOrInstallingCopy() {
        var containers = mock(WorkflowContainerMapper.class);
        var drafts = mock(WorkflowDraftRevisionMapper.class);
        var versions = mock(WorkflowDefinitionVersionMapper.class);
        var instances = mock(WorkflowInstanceMapper.class);
        var lifecycle = mock(WorkflowDraftLifecycleService.class);
        var installer = mock(WorkflowBuilderInstallationService.class);
        var service = new WorkflowTestDefinitionService(containers, drafts, versions, instances,
                new WorkflowDraftValidator(), lifecycle, installer);
        for (var condition : List.of("${state.approved == true}", "${runtime.ready}", "${state.code} matches \"[\"")) {
            var definition = definition(condition);
            assertEquals(HttpStatus.UNPROCESSABLE_ENTITY,
                    assertThrows(ApiException.class, () -> service.requireDefinition(definition)).getStatus());
            var source = new WorkflowTestDefinitionService.SourceSnapshot(42L, definition, "draft", "source", 1L, null,
                    WorkflowDefinitionCanonicalizer.sha256(definition));
            assertEquals(HttpStatus.UNPROCESSABLE_ENTITY, assertThrows(ApiException.class,
                    () -> service.createCopy(7L, "test-copy", source, Map.of(), WorkflowInstallationBindings.empty())).getStatus());
        }
        assertDoesNotThrow(() -> service.requireDefinition(definition("${state.approved} == true")));
        verifyNoInteractions(containers, drafts, versions, instances, lifecycle, installer);
    }

    private static Map<String, Object> definition(String condition) {
        return Map.of("entry", "branch", "nodes", List.of(Map.of("id", "branch", "type", "condition"),
                Map.of("id", "done", "type", "end")), "edges", List.of(Map.of("from", "branch", "to", "done", "condition", condition)),
                "meta", Map.of("capability", Map.of("model_invocable", false, "user_invocable", true,
                        "input_schema", Map.of(), "output_schema", Map.of(), "supports_hitl", false,
                        "export_fields", List.of(), "timeout_ms", 30_000, "concurrency_safe", true)));
    }
}
