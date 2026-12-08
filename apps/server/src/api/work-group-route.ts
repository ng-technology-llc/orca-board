import { segment7Contract, type Identity } from "@orca-board/contract";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement } from "@orpc/server";
import type { AuthService } from "../service/auth-service.ts";
import type { FastLaneError, FastLaneRelayService } from "../service/hub/index.ts";
import {
  buildOpenApiHandlerOptions,
  createContractAuthMiddleware,
  type ApiLogger,
  type ApiRouteHandler,
  type RequestContext,
} from "./orpc-shared.ts";
import { buildOrpcError } from "./segment3-handlers.ts";

function throwFastLaneError(err: FastLaneError): never {
  switch (err.code) {
    case "WORK_GROUP_NOT_FOUND":
      throw buildOrpcError("WORK_GROUP_NOT_FOUND", 404, { workGroupId: err.workGroupId }, false, "verify_work_group_id");
    case "INVALID_WORK_GROUP_STATE":
      throw buildOrpcError("INVALID_WORK_GROUP_STATE", 409, { currentState: err.currentState, reason: err.reason }, false, "check_work_group_state");
    case "PLAN_REVISION_CONFLICT":
      throw buildOrpcError("PLAN_REVISION_CONFLICT", 409, { expected: err.expected, actual: err.actual }, true, "refresh_work_group");
    case "ROLE_REPORT_FORBIDDEN_FOR_ROLE":
      throw buildOrpcError("ROLE_REPORT_FORBIDDEN_FOR_ROLE", 403, { role: err.role, kind: err.kind }, false, "use_allowed_report_kind");
    case "REPORT_ALREADY_SEALED":
      throw buildOrpcError("REPORT_ALREADY_SEALED", 409, { workGroupId: err.workGroupId, kind: err.kind }, false, "refresh_work_group");
    case "ROLE_CONCURRENCY_LIMIT_REACHED":
      throw buildOrpcError("ROLE_CONCURRENCY_LIMIT_REACHED", 409, { role: err.role, limit: err.limit }, true, "wait_for_role_slot");
    case "ROLE_QUESTION_NOT_FOUND":
      throw buildOrpcError("ROLE_QUESTION_NOT_FOUND", 404, { questionId: err.questionId }, false, "verify_role_question_id");
    case "ROLE_QUESTION_ALREADY_ANSWERED":
      throw buildOrpcError("ROLE_QUESTION_ALREADY_ANSWERED", 409, { questionId: err.questionId }, false, "refresh_role_questions");
    case "FORBIDDEN":
      throw buildOrpcError("FORBIDDEN", 403, { reason: err.reason }, false, "check_permissions");
    case "INVALID_INPUT":
      throw buildOrpcError("INVALID_INPUT", 400, { field: err.field, reason: err.reason }, false, "fix_input");
  }
}

function requireIdentity(identity: Identity | null): Identity {
  if (identity === null) {
    throw buildOrpcError("INTERNAL_ERROR", 500, {}, false, "report_internal_error");
  }
  return identity;
}

const workGroupRouteContract = {
  workGroups: {
    list: segment7Contract.workGroups.list,
    get: segment7Contract.workGroups.get,
    createFastTrack: segment7Contract.workGroups.createFastTrack,
    decideMerge: segment7Contract.workGroups.decideMerge,
    getMergePolicy: segment7Contract.workGroups.getMergePolicy,
    setMergePolicy: segment7Contract.workGroups.setMergePolicy,
    getAccounting: segment7Contract.workGroups.getAccounting,
    listAccounting: segment7Contract.workGroups.listAccounting,
    recordPostMergeIssue: segment7Contract.workGroups.recordPostMergeIssue,
  },
  roleReports: segment7Contract.roleReports,
  roleQuestions: segment7Contract.roleQuestions,
} as const;

export interface CreateWorkGroupRouteOptions {
  readonly authService: AuthService;
  readonly fastLaneRelayService: FastLaneRelayService;
  readonly logger: ApiLogger;
}

function unwrapResult<T>(res: { readonly ok: true; readonly output: T } | FastLaneError): T {
  if (!res.ok) throwFastLaneError(res);
  return res.output;
}

function createGuardedContract(options: CreateWorkGroupRouteOptions) {
  return implement(workGroupRouteContract)
    .$context<RequestContext>()
    .use(createContractAuthMiddleware(options.authService, options.logger));
}

function buildWorkGroupHandlers(
  guarded: ReturnType<typeof createGuardedContract>,
  svc: FastLaneRelayService,
) {
  return {
    list: guarded.workGroups.list.handler(({ input, context }) =>
      svc.listWorkGroups(requireIdentity(context.identity), input),
    ),
    get: guarded.workGroups.get.handler(({ input, context }) =>
      unwrapResult(svc.getWorkGroup(requireIdentity(context.identity), input.workGroupId)),
    ),
    createFastTrack: guarded.workGroups.createFastTrack.handler(async ({ input }) =>
      unwrapResult(await svc.createFastTrackWorkGroup(input)),
    ),
    decideMerge: guarded.workGroups.decideMerge.handler(async ({ input }) =>
      unwrapResult(await svc.decideMerge(input)),
    ),
    getMergePolicy: guarded.workGroups.getMergePolicy.handler(() => svc.getMergePolicy()),
    setMergePolicy: guarded.workGroups.setMergePolicy.handler(({ input }) => svc.setMergePolicy(input)),
    getAccounting: guarded.workGroups.getAccounting.handler(({ input }) =>
      unwrapResult(svc.getTaskAccounting(input.workGroupId)),
    ),
    listAccounting: guarded.workGroups.listAccounting.handler(({ input }) => svc.listTaskAccounting(input)),
    recordPostMergeIssue: guarded.workGroups.recordPostMergeIssue.handler(({ input }) =>
      unwrapResult(svc.recordPostMergeIssue(input)),
    ),
  };
}

export function createWorkGroupRouteHandler(
  options: CreateWorkGroupRouteOptions,
): ApiRouteHandler {
  const guarded = createGuardedContract(options);
  const svc = options.fastLaneRelayService;

  const router = guarded.router({
    workGroups: buildWorkGroupHandlers(guarded, svc),
    roleReports: {
      list: guarded.roleReports.list.handler(({ input, context }) =>
        unwrapResult(svc.listRoleReports(requireIdentity(context.identity), input)),
      ),
      submit: guarded.roleReports.submit.handler(async ({ input, context }) =>
        unwrapResult(await svc.submitRoleReport(requireIdentity(context.identity), input)),
      ),
    },
    roleQuestions: {
      list: guarded.roleQuestions.list.handler(({ input, context }) =>
        svc.listRoleQuestions(requireIdentity(context.identity), input),
      ),
      ask: guarded.roleQuestions.ask.handler(({ input, context }) =>
        unwrapResult(svc.askRoleQuestion(requireIdentity(context.identity), input)),
      ),
      answer: guarded.roleQuestions.answer.handler(async ({ input }) =>
        unwrapResult(await svc.answerRoleQuestion(input)),
      ),
    },
  });
  return new OpenAPIHandler(router, buildOpenApiHandlerOptions({ logger: options.logger }));
}
