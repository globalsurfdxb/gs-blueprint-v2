import "dotenv/config";
import { PrismaClient } from "./src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

async function main() {
  const yasir = await prisma.user.findFirst({
    where: { name: { contains: "Yasir" } },
    include: { roles: { include: { cluster: true, pod: true } } },
  });
  console.log("Yasir role:", yasir?.roles.map(r => ({ role: r.role, cluster: r.cluster?.name, pod: r.pod?.name })));

  const project = await prisma.project.findFirst({
    where: { name: { contains: "Dosteen Brand Com" } },
    include: { cluster: true, taskGroups: { include: { lead: true, pod: true } } },
  });
  console.log("Dosteen Brand Com cluster:", project?.cluster.name);
  console.log("Dosteen Brand Com task groups:", project?.taskGroups.map(g => ({ name: g.name, lead: g.lead.name, pod: g.pod?.name })));

  const yasirHasGroupHere = project?.taskGroups.some(g => g.leadUserId === yasir?.id);
  console.log("Does Yasir have a Task Group on Dosteen Brand Com?", yasirHasGroupHere);

  const yasirOwnTask = await prisma.task.findFirst({ where: { projectId: project?.id, assignedToId: yasir?.id } });
  console.log("Does Yasir have any task assigned to him on this project?", !!yasirOwnTask);
}
main().finally(() => prisma.$disconnect());
