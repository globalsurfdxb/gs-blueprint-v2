import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canCreateTaskInGroup, canSelfCreateInGroup, canAssignAnyoneInGroup, canManageSprints } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { createTask } from "@/lib/actions/tasks";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { TaskTypeFields } from "./task-type-fields";
import { TaskTypeProvider } from "./task-type-context";
import { AssigneeField } from "./assignee-field";

export default async function NewTaskPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ groupId?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const { id } = await params;
  const { groupId: requestedGroupId } = await searchParams;

  const project = await prisma.project.findUnique({
    where: { id },
    include: { client: true, taskGroups: { include: { lead: true, pod: { select: { name: true, bugTrackingEnabled: true, sprintWorkflowEnabled: true } } } } },
  });
  if (!project) notFound();

  // Task creation is project-wide for Leads: any Lead attached to this project (owner of
  // any Task Group on it) can create in every group here, not just their own — lets a
  // Lead hand a fresh task directly to a different team's Lead, not only via handoff.
  // A Contributor (not privileged) may only self-create in their own pod's group(s).
  const privileged = canCreateTaskInGroup(user, project);
  const eligibleGroups = privileged
    ? project.taskGroups
    : project.taskGroups.filter((g) => canSelfCreateInGroup(user, g));
  if (eligibleGroups.length === 0) {
    redirect(`/projects/${id}`);
  }

  const selectedGroup = requestedGroupId
    ? eligibleGroups.find((g) => g.id === requestedGroupId)
    : eligibleGroups.length === 1
      ? eligibleGroups[0]
      : undefined;

  if (requestedGroupId && !selectedGroup) {
    redirect(`/projects/${id}`);
  }

  // Assignable pool for this group: your own team — the discipline's own POD (which may
  // differ from the project's cluster/pod for a cross-cluster-attached Lead), plus the
  // group's Lead themself. Falls back to cluster-wide only for a legacy Task Group with
  // no snapshotted pod. Cross-team boundary: creating a task in a group that isn't your
  // own restricts the pool to just that group's Lead — you hand off to the Lead, never
  // straight to one of their Contributors (enforced server-side too).
  let assignees;
  if (!privileged) {
    // Contributor self-create: the task is always assigned to themselves — the only option.
    assignees = [{ id: user.id, name: user.name }];
  } else if (selectedGroup && !canAssignAnyoneInGroup(user, selectedGroup)) {
    assignees = selectedGroup.lead.isActive ? [selectedGroup.lead] : [];
  } else {
    const groupsToOfferAssigneesFor = selectedGroup ? [selectedGroup] : eligibleGroups;
    const podIds = groupsToOfferAssigneesFor.map((g) => g.podId).filter((id): id is string => id !== null);
    const clusterIds = groupsToOfferAssigneesFor
      .filter((g) => !g.podId)
      .map((g) => g.clusterId ?? project.clusterId);
    const podOrClusterMembers = await prisma.userRole.findMany({
      where: {
        OR: [
          ...(podIds.length > 0 ? [{ podId: { in: podIds } }] : []),
          ...(clusterIds.length > 0 ? [{ clusterId: { in: clusterIds } }] : []),
        ],
      },
      include: { user: true },
      distinct: ["userId"],
    });
    const assigneesById = new Map(podOrClusterMembers.map((r) => [r.user.id, r.user]));
    for (const g of groupsToOfferAssigneesFor) {
      assigneesById.set(g.lead.id, g.lead);
    }
    assignees = Array.from(assigneesById.values()).filter((u) => u.isActive);
  }

  // Sprint field (PRD 8.14): shown only when the chosen group's discipline has Sprint Workflow
  // on and the creator can manage sprints here. Backlog is the default; only Planned/Active
  // sprints are offered (a fresh task never lands in a Completed sprint).
  const sprintEnabledGroups = project.taskGroups.filter((g) => g.pod?.sprintWorkflowEnabled);
  const showSprintField =
    !!selectedGroup?.pod?.sprintWorkflowEnabled && canManageSprints(user, project, sprintEnabledGroups);
  const sprints = showSprintField
    ? await prisma.sprint.findMany({
        where: { projectId: id, status: { not: "COMPLETED" } },
        orderBy: [{ status: "asc" }, { startDate: "asc" }],
        select: { id: true, name: true, status: true },
      })
    : [];

  const createTaskWithProjectId = createTask.bind(null, project.id);

  return (
    <div className="max-w-md">
      <h1 className="text-xl font-semibold">New Task</h1>
      <p className="mt-1 text-sm text-gs-gray">{project.name} · {project.client.name}</p>

      <ActionForm
        action={createTaskWithProjectId}
        successMessage="Task created."
        className="mt-6 flex flex-col gap-4 rounded-lg border border-gs-gray/15 bg-white p-6"
      >
        <TaskTypeProvider>
        {!selectedGroup && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="groupId" className="text-sm font-medium">Task Group</label>
            <select
              id="groupId"
              name="groupId"
              required
              defaultValue=""
              className="rounded-md border border-gs-gray/30 px-3 py-2 text-sm outline-none focus:border-gs-red focus:ring-1 focus:ring-gs-red"
            >
              <option value="" disabled>Select a Task Group</option>
              {eligibleGroups.map((g) => (
                <option key={g.id} value={g.id}>{g.name} · {g.lead.name}</option>
              ))}
            </select>
            <p className="text-xs text-gs-gray">
              You have task authority in more than one group here — pick which one this task belongs to.
            </p>
          </div>
        )}
        {selectedGroup && <input type="hidden" name="groupId" value={selectedGroup.id} />}

        {/* Task Type + Bug fields only for a discipline with Bug Tracking enabled (PRD 8.2.4).
            Every other discipline's create screen is unchanged. */}
        {selectedGroup?.pod?.bugTrackingEnabled && <TaskTypeFields />}

        <div className="flex flex-col gap-1.5">
          <label htmlFor="name" className="text-sm font-medium">Task Name</label>
          <input
            id="name"
            name="name"
            required
            className="rounded-md border border-gs-gray/30 px-3 py-2 text-sm outline-none focus:border-gs-red focus:ring-1 focus:ring-gs-red"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="description" className="text-sm font-medium">
            Description <span className="text-gs-gray">(optional)</span>
          </label>
          <textarea
            id="description"
            name="description"
            rows={3}
            className="rounded-md border border-gs-gray/30 px-3 py-2 text-sm outline-none focus:border-gs-red focus:ring-1 focus:ring-gs-red"
          />
        </div>

        <AssigneeField
          assignees={assignees}
          leadId={selectedGroup?.lead.id ?? ""}
          leadName={selectedGroup?.lead.name ?? ""}
          bugTrackingEnabled={!!selectedGroup?.pod?.bugTrackingEnabled}
        />

        {showSprintField && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="sprintId" className="text-sm font-medium">
              Sprint <span className="text-gs-gray">(optional)</span>
            </label>
            <select
              id="sprintId"
              name="sprintId"
              defaultValue=""
              className="rounded-md border border-gs-gray/30 px-3 py-2 text-sm outline-none focus:border-gs-red focus:ring-1 focus:ring-gs-red"
            >
              <option value="">Backlog (no sprint)</option>
              {sprints.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}{s.status === "ACTIVE" ? " · Active" : ""}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="priority" className="text-sm font-medium">Priority</label>
            <select
              id="priority"
              name="priority"
              defaultValue="MEDIUM"
              className="rounded-md border border-gs-gray/30 px-3 py-2 text-sm outline-none focus:border-gs-red focus:ring-1 focus:ring-gs-red"
            >
              <option value="LOW">Low</option>
              <option value="MEDIUM">Medium</option>
              <option value="HIGH">High</option>
              <option value="URGENT">Urgent</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="dueDate" className="text-sm font-medium">Due Date</label>
            <input
              id="dueDate"
              name="dueDate"
              type="date"
              required
              className="rounded-md border border-gs-gray/30 px-3 py-2 text-sm outline-none focus:border-gs-red focus:ring-1 focus:ring-gs-red"
            />
          </div>
        </div>

        <SubmitButton
          pendingLabel="Creating…"
          className="mt-2 flex min-h-11 items-center rounded-md bg-gs-red px-4 text-sm font-medium text-white hover:opacity-90"
        >
          Create Task
        </SubmitButton>
        </TaskTypeProvider>
      </ActionForm>
    </div>
  );
}
