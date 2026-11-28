import "dotenv/config";
import { PrismaClient, RoleCode } from "@prisma/client";

const prisma = new PrismaClient();

const roles = [
  {
    code: "ADMINISTRATOR",
    name: "Administrator",
    description: "Hospital system administration.",
    permissions: [
      "dashboard.read", "users.manage", "roles.manage",
      "patients.read", "patients.create", "patients.update",
      "patients.documents.manage", "doctors.read", "doctors.manage",
      "departments.read", "departments.manage", "appointments.manage",
      "admissions.manage", "medical_records.read",
      "medical_records.manage", "laboratory.manage",
      "pharmacy.manage", "billing.manage", "staff.manage",
      "reports.read", "audit.read"
    ]
  },
  {
    code: "DOCTOR",
    name: "Doctor",
    description: "Clinical consultations and medical records.",
    permissions: [
      "dashboard.read", "patients.read",
      "medical_records.read", "medical_records.manage",
      "appointments.read", "appointments.update",
      "laboratory.create", "laboratory.read",
      "prescriptions.create", "admissions.read"
    ]
  },
  {
    code: "NURSE",
    name: "Nurse",
    description: "Patient nursing and care operations.",
    permissions: [
      "dashboard.read", "patients.read",
      "medical_records.read", "appointments.read",
      "admissions.read", "admissions.update"
    ]
  },
  {
    code: "RECEPTIONIST",
    name: "Receptionist",
    description: "Patient registration and appointment scheduling.",
    permissions: [
      "dashboard.read", "patients.read",
      "patients.create", "patients.update",
      "appointments.manage", "doctors.read",
      "departments.read", "admissions.read",
      "admissions.create"
    ]
  },
  {
    code: "LABORATORY_STAFF",
    name: "Laboratory Staff",
    description: "Laboratory operations and results.",
    permissions: [
      "dashboard.read", "patients.read",
      "laboratory.read", "laboratory.update",
      "laboratory.results.enter"
    ]
  },
  {
    code: "PHARMACIST",
    name: "Pharmacist",
    description: "Pharmacy and medicine inventory.",
    permissions: [
      "dashboard.read", "patients.read",
      "prescriptions.read", "prescriptions.dispense",
      "pharmacy.read", "pharmacy.manage"
    ]
  },
  {
    code: "ACCOUNTANT",
    name: "Accountant",
    description: "Billing and payment operations.",
    permissions: [
      "dashboard.read", "patients.read",
      "billing.read", "billing.manage",
      "payments.manage", "reports.revenue.read"
    ]
  }
] as const;

async function main() {
  for (const definition of roles) {
    const role = await prisma.role.upsert({
      where: { code: definition.code as RoleCode },
      update: {
        name: definition.name,
        description: definition.description
      },
      create: {
        code: definition.code as RoleCode,
        name: definition.name,
        description: definition.description
      }
    });

    await prisma.$transaction([
      prisma.rolePermission.deleteMany({
        where: { roleId: role.id }
      }),
      prisma.rolePermission.createMany({
        data: definition.permissions.map(permission => ({
          roleId: role.id,
          permission
        }))
      })
    ]);

    console.log(`Seeded: ${definition.name}`);
  }

  console.log("All seven hospital roles seeded successfully.");
}

main()
  .catch(error => {
    console.error("Seeding failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
