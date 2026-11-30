import express, { type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { PrismaClient, RoleCode, UserStatus } from "@prisma/client";
import { z } from "zod";
import dotenv from "dotenv";

dotenv.config();

const requiredEnv = [
  "DATABASE_URL",
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
  "ADMIN_BOOTSTRAP_KEY",
];

for (const key of requiredEnv) {
  if (!process.env[key] || process.env[key]!.length < 32) {
    throw new Error(`Missing or invalid environment variable: ${key}`);
  }
}

const prisma = new PrismaClient();
const app = express();

const PORT = Number(process.env.PORT) || 5000;
const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET!;
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET!;
const BOOTSTRAP_KEY = process.env.ADMIN_BOOTSTRAP_KEY!;
const REFRESH_DAYS = Math.max(1, Number(process.env.REFRESH_TOKEN_DAYS) || 7);
const COOKIE_NAME = "hbee_refresh";
const isProduction = process.env.NODE_ENV === "production";

type AuthContext = {
  userId: string;
  username: string;
  roles: string[];
  permissions: string[];
};

type AuthRequest = Request & { auth?: AuthContext };

const accountSchema = z.object({
  username: z.string().trim().min(3).max(40),
  email: z.string().trim().email().max(150),
  password: z.string().min(12).max(128),
});

const loginSchema = z.object({
  username: z.string().trim().min(1).max(40),
  password: z.string().min(1).max(128),
});

const staffSchema = accountSchema.extend({
  roleCode: z.string().min(1),
});

const invoiceItemSchema = z.object({
  description: z.string().trim().min(1).max(250),
  category: z.enum([
    "CONSULTATION",
    "LABORATORY",
    "PHARMACY",
    "ADMISSION",
    "OTHER",
  ]),
  quantity: z.number().int().min(1).max(100000),
  unitPrice: z.string().regex(/^\d+(\.\d{1,2})?$/),
});

const createInvoiceSchema = z.object({
  patientId: z.string().uuid(),
  admissionId: z.string().uuid().optional().nullable(),
  discount: z.string().regex(/^\d+(\.\d{1,2})?$/).default("0"),
  tax: z.string().regex(/^\d+(\.\d{1,2})?$/).default("0"),
  dueAt: z.string().datetime().optional(),
  items: z.array(invoiceItemSchema).min(1).max(100),
});

const createPaymentSchema = z.object({
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/),
  method: z.enum(["CASH", "CARD", "BANK_TRANSFER", "OTHER"]),
  reference: z.string().trim().max(150).optional(),
});

function moneyToCents(value: string): number {
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function centsToMoney(value: number): string {
  return (value / 100).toFixed(2);
}

function createDocumentNumber(prefix: string): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return `${prefix}-${date}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

function setRefreshCookie(res: Response, token: string) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: "strict",
    path: "/api/auth",
    maxAge: REFRESH_DAYS * 24 * 60 * 60 * 1000,
  });
}

function clearRefreshCookie(res: Response) {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    secure: isProduction,
    sameSite: "strict",
    path: "/api/auth",
  });
}

function createAccessToken(userId: string) {
  return jwt.sign({ sub: userId }, ACCESS_SECRET, {
    expiresIn: "15m",
    issuer: "hbee-hms",
    audience: "hbee-staff",
  });
}

async function audit(
  action: string,
  req: Request,
  userId?: string,
  entityId?: string,
) {
  await prisma.auditLog.create({
    data: {
      action,
      entityType: "USER",
      entityId,
      userId,
      ipAddress: req.ip,
    },
  });
}

async function issueSession(userId: string) {
  const rawRefreshToken = randomBytes(48).toString("base64url");
  const expiresAt = new Date(Date.now() + REFRESH_DAYS * 86400000);

  await prisma.refreshToken.create({
    data: {
      userId,
      tokenHash: hashToken(rawRefreshToken),
      expiresAt,
    },
  });

  return {
    accessToken: createAccessToken(userId),
    refreshToken: rawRefreshToken,
  };
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many authentication attempts. Try again later.",
  },
});

const bootstrapLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});

async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const header = req.headers.authorization;

    if (!header?.startsWith("Bearer ")) {
      res.status(401).json({ success: false, message: "Authentication required." });
      return;
    }

    const token = header.slice(7);
    const payload = jwt.verify(token, ACCESS_SECRET, {
      issuer: "hbee-hms",
      audience: "hbee-staff",
    }) as JwtPayload;

    if (!payload.sub) {
      res.status(401).json({ success: false, message: "Invalid session." });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        username: true,
        status: true,
        roles: {
          select: {
            role: {
              select: {
                code: true,
                permissions: {
                  select: { permission: true },
                },
              },
            },
          },
        },
      },
    });

    if (!user || user.status !== UserStatus.ACTIVE) {
      res.status(401).json({ success: false, message: "Account unavailable." });
      return;
    }

    const roles = user.roles.map((item) => item.role.code);
    const permissions = [
      ...new Set(
        user.roles.flatMap((item) =>
          item.role.permissions.map((permission) => permission.permission),
        ),
      ),
    ];

    (req as AuthRequest).auth = {
      userId: user.id,
      username: user.username,
      roles,
      permissions,
    };

    next();
  } catch {
    res.status(401).json({ success: false, message: "Invalid or expired session." });
  }
}

function requirePermission(permission: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const auth = (req as AuthRequest).auth;

    if (!auth?.permissions.includes(permission)) {
      res.status(403).json({
        success: false,
        message: "You do not have permission to perform this action.",
      });
      return;
    }

    next();
  };
}
function requireAnyPermission(permissions: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const auth = (req as AuthRequest).auth;

    if (!auth || !permissions.some((permission) =>
      auth.permissions.includes(permission)
    )) {
      return res.status(403).json({
        message: "You do not have permission to access this resource.",
      });
    }

    next();
  };
}

app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:5173",
  credentials: true,
}));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());

app.get("/api/health", (_req, res) => {
  res.json({
    success: true,
    message: "H-Bee HMS API is running",
    data: { timestamp: new Date().toISOString() },
  });
});

// One-time initial administrator creation.
// Disabled automatically after the first administrator exists.
app.post("/api/auth/bootstrap", bootstrapLimiter, async (req, res) => {
  try {
    const suppliedKey = req.headers["x-bootstrap-key"];
    const key = typeof suppliedKey === "string" ? suppliedKey : "";

    const suppliedBuffer = Buffer.from(key);
    const expectedBuffer = Buffer.from(BOOTSTRAP_KEY);

    if (
      suppliedBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(suppliedBuffer, expectedBuffer)
    ) {
      res.status(403).json({ success: false, message: "Invalid bootstrap authorization." });
      return;
    }

    const existingAdmin = await prisma.userRole.findFirst({
      where: { role: { code: RoleCode.ADMINISTRATOR } },
    });

    if (existingAdmin) {
      res.status(409).json({
        success: false,
        message: "Initial administrator has already been created.",
      });
      return;
    }

    const parsed = accountSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Invalid account details.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    const passwordHash = await bcrypt.hash(parsed.data.password, 12);

    const user = await prisma.user.create({
      data: {
        username: parsed.data.username,
        email: parsed.data.email,
        passwordHash,
        roles: {
          create: {
            role: {
              connect: { code: RoleCode.ADMINISTRATOR },
            },
          },
        },
      },
      select: { id: true, username: true, email: true },
    });

    await audit("ADMIN_BOOTSTRAP_CREATED", req, user.id, user.id);

    res.status(201).json({
      success: true,
      message: "Initial administrator created. You can now log in.",
      data: user,
    });
  } catch (error) {
    console.error("Administrator bootstrap failed:", error);
    res.status(500).json({ success: false, message: "Administrator creation failed." });
  }
});

// Staff login
app.post("/api/auth/login", loginLimiter, async (req, res) => {
  try {
    const parsed = loginSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ success: false, message: "Invalid login details." });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { username: parsed.data.username },
      include: {
        roles: {
          include: {
            role: { include: { permissions: true } },
          },
        },
      },
    });

    if (
      !user ||
      user.status !== UserStatus.ACTIVE ||
      !(await bcrypt.compare(parsed.data.password, user.passwordHash))
    ) {
      await audit("AUTH_LOGIN_FAILED", req, user?.id);
      res.status(401).json({
        success: false,
        message: "Invalid username or password.",
      });
      return;
    }

    const session = await issueSession(user.id);

    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    await audit("AUTH_LOGIN_SUCCESS", req, user.id);

    setRefreshCookie(res, session.refreshToken);

    res.json({
      success: true,
      message: "Login successful.",
      data: {
        accessToken: session.accessToken,
        user: {
          id: user.id,
          username: user.username,
          email: user.email,
          roles: user.roles.map((item) => item.role.code),
          permissions: [
            ...new Set(
              user.roles.flatMap((item) =>
                item.role.permissions.map((permission) => permission.permission),
              ),
            ),
          ],
        },
      },
    });
  } catch (error) {
    console.error("Login failed:", error);
    res.status(500).json({ success: false, message: "Unable to complete login." });
  }
});

// Refresh-token rotation
app.post("/api/auth/refresh", loginLimiter, async (req, res) => {
  try {
    const rawToken = req.cookies?.[COOKIE_NAME];

    if (!rawToken || typeof rawToken !== "string") {
      clearRefreshCookie(res);
      res.status(401).json({ success: false, message: "Session expired." });
      return;
    }

    const tokenHash = hashToken(rawToken);
    const stored = await prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (
      !stored ||
      stored.revokedAt ||
      stored.expiresAt <= new Date() ||
      stored.user.status !== UserStatus.ACTIVE
    ) {
      clearRefreshCookie(res);
      res.status(401).json({ success: false, message: "Session expired." });
      return;
    }

    const newRawToken = randomBytes(48).toString("base64url");
    const newExpiresAt = new Date(Date.now() + REFRESH_DAYS * 86400000);

    const rotated = await prisma.$transaction(async (tx) => {
      const result = await tx.refreshToken.updateMany({
        where: {
          id: stored.id,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { revokedAt: new Date() },
      });

      if (result.count !== 1) return false;

      await tx.refreshToken.create({
        data: {
          userId: stored.userId,
          tokenHash: hashToken(newRawToken),
          expiresAt: newExpiresAt,
        },
      });

      return true;
    });

    if (!rotated) {
      clearRefreshCookie(res);
      res.status(401).json({ success: false, message: "Session is no longer valid." });
      return;
    }

    setRefreshCookie(res, newRawToken);

    res.json({
      success: true,
      data: { accessToken: createAccessToken(stored.userId) },
    });
  } catch (error) {
    console.error("Refresh failed:", error);
    res.status(500).json({ success: false, message: "Unable to refresh session." });
  }
});

// Logout and revoke the current refresh session
app.post("/api/auth/logout", async (req, res) => {
  try {
    const rawToken = req.cookies?.[COOKIE_NAME];

    if (typeof rawToken === "string") {
      const stored = await prisma.refreshToken.findUnique({
        where: { tokenHash: hashToken(rawToken) },
      });

      if (stored && !stored.revokedAt) {
        await prisma.refreshToken.update({
          where: { id: stored.id },
          data: { revokedAt: new Date() },
        });

        await audit("AUTH_LOGOUT", req, stored.userId);
      }
    }

    clearRefreshCookie(res);
    res.json({ success: true, message: "Logged out successfully." });
  } catch (error) {
    console.error("Logout failed:", error);
    clearRefreshCookie(res);
    res.status(500).json({ success: false, message: "Unable to complete logout." });
  }
});

// Current authenticated staff member
app.get("/api/auth/me", authenticate, async (req, res) => {
  const auth = (req as AuthRequest).auth!;

  res.json({
    success: true,
    data: {
      id: auth.userId,
      username: auth.username,
      roles: auth.roles,
      permissions: auth.permissions,
    },
  });
});

// Administrator creates staff accounts
app.post(
  "/api/auth/staff",
  authenticate,
  requirePermission("users.manage"),
  async (req, res) => {
    try {
      const parsed = staffSchema.safeParse(req.body);

      if (!parsed.success) {
        res.status(400).json({
          success: false,
          message: "Invalid staff account details.",
          errors: parsed.error.flatten(),
        });
        return;
      }

      const roleCode = parsed.data.roleCode as RoleCode;
      const role = await prisma.role.findUnique({ where: { code: roleCode } });

      if (!role) {
        res.status(400).json({ success: false, message: "Unknown staff role." });
        return;
      }

      const passwordHash = await bcrypt.hash(parsed.data.password, 12);

      const user = await prisma.user.create({
        data: {
          username: parsed.data.username,
          email: parsed.data.email,
          passwordHash,
          roles: { create: { role: { connect: { id: role.id } } } },
        },
        select: { id: true, username: true, email: true },
      });

      await audit(
        "STAFF_ACCOUNT_CREATED",
        req,
        (req as AuthRequest).auth!.userId,
        user.id,
      );

      res.status(201).json({
        success: true,
        message: "Staff account created.",
        data: { ...user, role: role.code },
      });
    } catch (error) {
      console.error("Staff creation failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to create staff account. Check for duplicate username or email.",
      });
    }
  },
);



// Patient management Ã¢â‚¬â€ staff-only patient records.
const patientCreateSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  dateOfBirth: z.string().optional().nullable(),
  gender: z.enum(["MALE", "FEMALE", "OTHER", "UNKNOWN"]).default("UNKNOWN"),
  bloodGroup: z.enum(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]).optional().nullable(),
  phone: z.string().trim().max(30).optional().nullable(),
  email: z.string().trim().email().max(150).optional().or(z.literal("")).nullable(),
  address: z.string().trim().max(500).optional().nullable(),
  emergencyName: z.string().trim().max(160).optional().nullable(),
  emergencyPhone: z.string().trim().max(30).optional().nullable(),
  status: z.enum(["ACTIVE", "INACTIVE", "DECEASED"]).default("ACTIVE"),
}).superRefine((value, ctx) => {
  if (value.dateOfBirth) {
    const date = new Date(value.dateOfBirth);
    if (Number.isNaN(date.getTime()) || date > new Date()) {
      ctx.addIssue({ code: "custom", path: ["dateOfBirth"], message: "Date of birth must be a valid date in the past." });
    }
  }
});

const patientUpdateSchema = z.object({
  firstName: z.string().trim().min(1).max(80).optional(),
  lastName: z.string().trim().min(1).max(80).optional(),
  dateOfBirth: z.string().optional().nullable(),
  gender: z.enum(["MALE", "FEMALE", "OTHER", "UNKNOWN"]).optional(),
  bloodGroup: z.enum(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]).optional().nullable(),
  phone: z.string().trim().max(30).optional().nullable(),
  email: z.string().trim().email().max(150).optional().or(z.literal("")).nullable(),
  address: z.string().trim().max(500).optional().nullable(),
  emergencyName: z.string().trim().max(160).optional().nullable(),
  emergencyPhone: z.string().trim().max(30).optional().nullable(),
  status: z.enum(["ACTIVE", "INACTIVE", "DECEASED"]).optional(),
}).superRefine((value, ctx) => {
  if (value.dateOfBirth) {
    const date = new Date(value.dateOfBirth);
    if (Number.isNaN(date.getTime()) || date > new Date()) {
      ctx.addIssue({ code: "custom", path: ["dateOfBirth"], message: "Date of birth must be a valid date in the past." });
    }
  }
});

function patientNumber() {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  return `HB-${date}-${randomBytes(3).toString("hex").toUpperCase()}`;
}

async function patientAudit(action: string, req: Request, patientId: string) {
  const auth = (req as AuthRequest).auth;
  await prisma.auditLog.create({
    data: {
      action,
      entityType: "PATIENT",
      entityId: patientId,
      userId: auth?.userId,
      ipAddress: req.ip,
    },
  });
}

app.get(
  "/api/patients",
  authenticate,
  requirePermission("patients.read"),
  async (req, res) => {
    try {
      const page = Math.max(1, Number(req.query.page) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
      const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
      const status = typeof req.query.status === "string" ? req.query.status : "ALL";
      const where = {
        ...(status !== "ALL" && ["ACTIVE", "INACTIVE", "DECEASED"].includes(status)
          ? { status: status as "ACTIVE" | "INACTIVE" | "DECEASED" }
          : {}),
        ...(search ? {
          OR: [
            { patientNo: { contains: search, mode: "insensitive" as const } },
            { firstName: { contains: search, mode: "insensitive" as const } },
            { lastName: { contains: search, mode: "insensitive" as const } },
            { phone: { contains: search, mode: "insensitive" as const } },
            { email: { contains: search, mode: "insensitive" as const } },
          ],
        } : {}),
      };
      const [patients, total] = await prisma.$transaction([
        prisma.patient.findMany({
          where,
          orderBy: [{ registeredAt: "desc" }],
          skip: (page - 1) * pageSize,
          take: pageSize,
          select: {
            id: true, patientNo: true, firstName: true, lastName: true,
            dateOfBirth: true, gender: true, bloodGroup: true, phone: true,
            email: true, address: true, emergencyName: true, emergencyPhone: true,
            status: true, registeredAt: true, updatedAt: true,
            _count: { select: { appointments: true, admissions: true, medicalRecords: true } },
          },
        }),
        prisma.patient.count({ where }),
      ]);
      res.json({ success: true, data: { patients, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } } });
    } catch (error) {
      console.error("Patient listing failed:", error);
      res.status(500).json({ success: false, message: "Unable to retrieve patient records." });
    }
  },
);


app.get(
  "/api/dashboard/overview",
  authenticate,
  requireAnyPermission([
    "patients.read",
    "appointments.read",
    "admissions.read",
    "doctors.read",
  ]),
  async (req, res) => {
    try {
      const auth = (req as AuthRequest).auth!;
      const permissions = auth.permissions;

      const canReadPatients = permissions.includes("patients.read");
      const canReadAppointments = permissions.includes("appointments.read");
      const canReadAdmissions = permissions.includes("admissions.read");
      const canReadDoctors = permissions.includes("doctors.read");

      // Use the server's local calendar day.
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);

      const [
        totalPatients,
        activePatients,
        todayAppointments,
        appointmentsByStatus,
        activeAdmissions,
        totalDoctors,
        recentPatients,
        upcomingAppointments,
        currentAdmissions,
      ] = await Promise.all([
        canReadPatients
          ? prisma.patient.count()
          : Promise.resolve(null),

        canReadPatients
          ? prisma.patient.count({ where: { status: "ACTIVE" } })
          : Promise.resolve(null),

        canReadAppointments
          ? prisma.appointment.count({
            where: {
              scheduledAt: {
                gte: today,
                lt: tomorrow,
              },
            },
          })
          : Promise.resolve(null),

        canReadAppointments
          ? prisma.appointment.groupBy({
            by: ["status"],
            where: {
              scheduledAt: {
                gte: today,
                lt: tomorrow,
              },
            },
            _count: { _all: true },
          })
          : Promise.resolve(null),

        canReadAdmissions
          ? prisma.admission.count({
            where: { status: "ADMITTED" },
          })
          : Promise.resolve(null),

        canReadDoctors
          ? prisma.doctor.count()
          : Promise.resolve(null),

        canReadPatients
          ? prisma.patient.findMany({
            orderBy: { registeredAt: "desc" },
            take: 5,
            select: {
              id: true,
              patientNo: true,
              firstName: true,
              lastName: true,
              gender: true,
              registeredAt: true,
              status: true,
            },
          })
          : Promise.resolve(null),

        canReadAppointments
          ? prisma.appointment.findMany({
            where: {
              scheduledAt: {
                gte: today,
              },
              status: {
                in: ["SCHEDULED", "CHECKED_IN", "IN_PROGRESS"],
              },
            },
            orderBy: { scheduledAt: "asc" },
            take: 5,
            select: {
              id: true,
              scheduledAt: true,
              status: true,
              patient: {
                select: {
                  patientNo: true,
                  firstName: true,
                  lastName: true,
                },
              },
              doctor: {
                select: {
                  employee: {
                    select: {
                      firstName: true,
                      lastName: true,
                    },
                  },
                },
              },
              department: {
                select: {
                  name: true,
                },
              },
            },
          })
          : Promise.resolve(null),

        canReadAdmissions
          ? prisma.admission.findMany({
            where: { status: "ADMITTED" },
            orderBy: { admittedAt: "desc" },
            take: 5,
            select: {
              id: true,
              admissionNo: true,
              bedNumber: true,
              admittedAt: true,
              patient: {
                select: {
                  patientNo: true,
                  firstName: true,
                  lastName: true,
                },
              },
              department: {
                select: {
                  name: true,
                },
              },
            },
          })
          : Promise.resolve(null),
      ]);

      res.json({
        success: true,
        data: {
          summary: {
            totalPatients,
            activePatients,
            todayAppointments,
            activeAdmissions,
            totalDoctors,
          },
          appointmentsByStatus,
          recentPatients,
          upcomingAppointments,
          currentAdmissions,
          access: {
            patients: canReadPatients,
            appointments: canReadAppointments,
            admissions: canReadAdmissions,
            doctors: canReadDoctors,
          },
        },
      });
    } catch (error) {
      console.error("Dashboard overview failed:", error);

      res.status(500).json({
        success: false,
        message: "Unable to retrieve dashboard information.",
      });
    }
  },
);


app.get(
  "/api/patients/:id",
  authenticate,
  requirePermission("patients.read"),
  async (req, res) => {
    try {
      const patientId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (typeof patientId !== "string" || patientId.length === 0) {
        res.status(400).json({ success: false, message: "Invalid patient identifier." });
        return;
      }
      const patient = await prisma.patient.findUnique({
        where: { id: patientId },
        include: {
          _count: { select: { appointments: true, admissions: true, medicalRecords: true, documents: true } },
        },
      });
      if (!patient) {
        res.status(404).json({ success: false, message: "Patient record not found." });
        return;
      }
      await patientAudit("PATIENT_VIEWED", req, patient.id);
      res.json({ success: true, data: patient });
    } catch (error) {
      console.error("Patient retrieval failed:", error);
      res.status(500).json({ success: false, message: "Unable to retrieve patient record." });
    }
  },
);

app.post(
  "/api/patients",
  authenticate,
  requirePermission("patients.create"),
  async (req, res) => {
    const parsed = patientCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, message: "Please check the patient details.", errors: parsed.error.flatten() });
      return;
    }
    try {
      const data = parsed.data;
      const patient = await prisma.patient.create({
        data: {
          patientNo: patientNumber(),
          firstName: data.firstName,
          lastName: data.lastName,
          dateOfBirth: data.dateOfBirth ? new Date(data.dateOfBirth) : null,
          gender: data.gender,
          bloodGroup: data.bloodGroup || null,
          phone: data.phone || null,
          email: data.email || null,
          address: data.address || null,
          emergencyName: data.emergencyName || null,
          emergencyPhone: data.emergencyPhone || null,
          status: data.status,
        },
      });
      await patientAudit("PATIENT_REGISTERED", req, patient.id);
      res.status(201).json({ success: true, message: "Patient registered successfully.", data: patient });
    } catch (error) {
      console.error("Patient registration failed:", error);
      res.status(500).json({ success: false, message: "Unable to register patient." });
    }
  },
);

app.patch(
  "/api/patients/:id",
  authenticate,
  requirePermission("patients.update"),
  async (req, res) => {
    const parsed = patientUpdateSchema.safeParse(req.body);
    if (!parsed.success || Object.keys(parsed.success ? parsed.data : {}).length === 0) {
      res.status(400).json({ success: false, message: "Provide valid patient details to update.", errors: parsed.success ? undefined : parsed.error.flatten() });
      return;
    }
    try {
      const patientId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

      if (typeof patientId !== "string" || patientId.length === 0) {
        res.status(400).json({ success: false, message: "Invalid patient identifier." });
        return;
      }

      const existing = await prisma.patient.findUnique({ where: { id: patientId }, select: { id: true } });
      if (!existing) {
        res.status(404).json({ success: false, message: "Patient record not found." });
        return;
      }
      const data = parsed.data;
      const patient = await prisma.patient.update({
        where: { id: patientId },
        data: {
          ...(data.firstName !== undefined ? { firstName: data.firstName } : {}),
          ...(data.lastName !== undefined ? { lastName: data.lastName } : {}),
          ...(data.dateOfBirth !== undefined ? { dateOfBirth: data.dateOfBirth ? new Date(data.dateOfBirth) : null } : {}),
          ...(data.gender !== undefined ? { gender: data.gender } : {}),
          ...(data.bloodGroup !== undefined ? { bloodGroup: data.bloodGroup || null } : {}),
          ...(data.phone !== undefined ? { phone: data.phone || null } : {}),
          ...(data.email !== undefined ? { email: data.email || null } : {}),
          ...(data.address !== undefined ? { address: data.address || null } : {}),
          ...(data.emergencyName !== undefined ? { emergencyName: data.emergencyName || null } : {}),
          ...(data.emergencyPhone !== undefined ? { emergencyPhone: data.emergencyPhone || null } : {}),
          ...(data.status !== undefined ? { status: data.status } : {}),
        },
      });
      await patientAudit("PATIENT_UPDATED", req, patient.id);
      res.json({ success: true, message: "Patient record updated successfully.", data: patient });
    } catch (error) {
      console.error("Patient update failed:", error);
      res.status(500).json({ success: false, message: "Unable to update patient record." });
    }
  },
);

// ================= DEPARTMENT MANAGEMENT =================

const departmentSchema = z.object({
  code: z.string().trim().min(2).max(20)
    .regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).nullable().optional(),
});

const departmentUpdateSchema = departmentSchema.partial();

const doctorSchema = z.object({
  employeeNo: z.string().trim().min(2).max(30),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(150).or(z.literal("")).nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  hiredAt: z.string().nullable().optional(),
  status: z.enum(["ACTIVE", "INACTIVE", "ON_LEAVE"]).default("ACTIVE"),
  departmentId: z.string().uuid().nullable().optional(),
  licenseNumber: z.string().trim().min(2).max(60),
  specialization: z.string().trim().max(120).nullable().optional(),
  consultationFee: z.coerce.number().min(0).max(999999999).default(0),
});

const doctorUpdateSchema = doctorSchema.partial();

async function managementAudit(
  action: string,
  req: Request,
  entityType: string,
  entityId: string,
) {
  const auth = (req as AuthRequest).auth;
  await prisma.auditLog.create({
    data: {
      action,
      entityType,
      entityId,
      userId: auth?.userId,
      ipAddress: req.ip,
    },
  });
}
// ==========================================
// ADMISSION MANAGEMENT
// ==========================================

const admissionCreateSchema = z.object({
  patientId: z.string().uuid(),
  departmentId: z.string().uuid(),
  attendingDoctorId: z.string().uuid().optional().nullable(),
  reason: z.string().trim().min(1).max(1000),
  bedNumber: z.string().trim().max(50).optional().nullable(),
  admittedAt: z.string().datetime().optional(),
});

const admissionUpdateSchema = z.object({
  attendingDoctorId: z.string().uuid().optional().nullable(),
  reason: z.string().trim().min(1).max(1000).optional(),
  bedNumber: z.string().trim().max(50).optional().nullable(),
});

const admissionTransferSchema = z.object({
  departmentId: z.string().uuid(),
  attendingDoctorId: z.string().uuid().optional().nullable(),
  reason: z.string().trim().min(1).max(1000).optional(),
  bedNumber: z.string().trim().max(50).optional().nullable(),
});

const admissionDischargeSchema = z.object({
  dischargedAt: z.string().datetime().optional(),
});

function admissionPermission(mode: "read" | "create" | "update") {
  return (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    const permissions =
      (req as AuthRequest).auth?.permissions ?? [];

    const allowed: Record<typeof mode, string[]> = {
      read: ["admissions.read", "admissions.manage"],
      create: ["admissions.create", "admissions.manage"],
      update: ["admissions.update", "admissions.manage"],
    };

    if (!allowed[mode].some((permission) =>
      permissions.includes(permission)
    )) {
      res.status(403).json({
        success: false,
        message: "You do not have permission to perform this action.",
      });
      return;
    }

    next();
  };
}

const admissionInclude = {
  patient: {
    select: {
      id: true,
      patientNo: true,
      firstName: true,
      lastName: true,
      phone: true,
      status: true,
    },
  },
  department: {
    select: {
      id: true,
      code: true,
      name: true,
    },
  },
  attendingDoctor: {
    include: {
      employee: {
        select: {
          firstName: true,
          lastName: true,
          employeeNo: true,
          status: true,
        },
      },
    },
  },
};

function generateAdmissionNumber() {
  const date = new Date()
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, "");

  return `ADM-${date}-${globalThis.crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

async function validateAdmissionResources(
  patientId: string,
  departmentId: string,
  attendingDoctorId?: string | null,
) {
  const [patient, department] = await Promise.all([
    prisma.patient.findUnique({
      where: { id: patientId },
      select: { id: true, status: true },
    }),
    prisma.department.findUnique({
      where: { id: departmentId },
      select: { id: true },
    }),
  ]);

  if (!patient || patient.status !== "ACTIVE") {
    return "The selected patient does not exist or is inactive.";
  }

  if (!department) {
    return "The selected department does not exist.";
  }

  if (attendingDoctorId) {
    const doctor = await prisma.doctor.findUnique({
      where: { id: attendingDoctorId },
      include: {
        employee: {
          select: { status: true },
        },
      },
    });

    if (!doctor || doctor.employee.status !== "ACTIVE") {
      return "The selected doctor does not exist or is inactive.";
    }

    if (doctor.departmentId !== departmentId) {
      return "The selected doctor does not belong to this department.";
    }
  }

  return null;
}
// GET ALL ADMISSIONS
app.get(
  "/api/admissions",
  authenticate,
  admissionPermission("read"),
  async (req: Request, res: Response) => {
    try {
      const search = String(req.query.search ?? "").trim();
      const status = String(req.query.status ?? "");
      const departmentId = String(req.query.departmentId ?? "");
      const patientId = String(req.query.patientId ?? "");

      const validStatuses = [
        "ADMITTED",
        "DISCHARGED",
        "TRANSFERRED",
      ];

      if (status && !validStatuses.includes(status)) {
        res.status(400).json({
          success: false,
          message: "Invalid admission status.",
        });
        return;
      }

      const admissions = await prisma.admission.findMany({
        where: {
          ...(status ? {
            status: status as
              | "ADMITTED"
              | "DISCHARGED"
              | "TRANSFERRED"
          } : {}),
          ...(departmentId ? { departmentId } : {}),
          ...(patientId ? { patientId } : {}),
          ...(search
            ? {
              OR: [
                {
                  admissionNo: {
                    contains: search,
                    mode: "insensitive",
                  },
                },
                {
                  bedNumber: {
                    contains: search,
                    mode: "insensitive",
                  },
                },
                {
                  patient: {
                    OR: [
                      {
                        firstName: {
                          contains: search,
                          mode: "insensitive",
                        },
                      },
                      {
                        lastName: {
                          contains: search,
                          mode: "insensitive",
                        },
                      },
                      {
                        patientNo: {
                          contains: search,
                          mode: "insensitive",
                        },
                      },
                    ],
                  },
                },
              ],
            }
            : {}),
        },
        include: admissionInclude,
        orderBy: { admittedAt: "desc" },
        take: 200,
      });

      res.json({
        success: true,
        data: admissions,
      });
    } catch (error) {
      console.error("List admissions error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to retrieve admissions.",
      });
    }
  },
);

// GET ADMISSION DETAILS
app.get(
  "/api/admissions/:id",
  authenticate,
  admissionPermission("read"),
  async (req: Request, res: Response) => {
    try {
      const admission = await prisma.admission.findUnique({
        where: { id: String(req.params.id) },
        include: admissionInclude,
      });

      if (!admission) {
        res.status(404).json({
          success: false,
          message: "Admission not found.",
        });
        return;
      }

      res.json({
        success: true,
        data: admission,
      });
    } catch (error) {
      console.error("Get admission error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to retrieve admission details.",
      });
    }
  },
);

// CREATE ADMISSION
app.post(
  "/api/admissions",
  authenticate,
  admissionPermission("create"),
  async (req: Request, res: Response) => {
    try {
      const parsed = admissionCreateSchema.safeParse(req.body);

      if (!parsed.success) {
        res.status(400).json({
          success: false,
          message: "Invalid admission information.",
          errors: parsed.error.flatten(),
        });
        return;
      }

      const data = parsed.data;

      const validationError = await validateAdmissionResources(
        data.patientId,
        data.departmentId,
        data.attendingDoctorId,
      );

      if (validationError) {
        res.status(400).json({
          success: false,
          message: validationError,
        });
        return;
      }

      const existingAdmission = await prisma.admission.findFirst({
        where: {
          patientId: data.patientId,
          status: "ADMITTED",
        },
      });

      if (existingAdmission) {
        res.status(409).json({
          success: false,
          message: "This patient already has an active admission.",
        });
        return;
      }

      const admittedAt = data.admittedAt
        ? new Date(data.admittedAt)
        : new Date();

      const admission = await prisma.admission.create({
        data: {
          admissionNo: generateAdmissionNumber(),
          patientId: data.patientId,
          departmentId: data.departmentId,
          attendingDoctorId: data.attendingDoctorId ?? null,
          reason: data.reason,
          bedNumber: data.bedNumber ?? null,
          admittedAt,
        },
        include: admissionInclude,
      });

      await managementAudit(
        "ADMISSION_CREATED",
        req,
        "Admission",
        admission.id,
      );

      res.status(201).json({
        success: true,
        message: "Patient admitted successfully.",
        data: admission,
      });
    } catch (error) {
      console.error("Create admission error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to create admission.",
      });
    }
  },
);

// UPDATE ADMISSION DETAILS
app.patch(
  "/api/admissions/:id",
  authenticate,
  admissionPermission("update"),
  async (req: Request, res: Response) => {
    try {
      const parsed = admissionUpdateSchema.safeParse(req.body);

      if (!parsed.success) {
        res.status(400).json({
          success: false,
          message: "Invalid admission information.",
          errors: parsed.error.flatten(),
        });
        return;
      }

      const existing = await prisma.admission.findUnique({
        where: { id: String(req.params.id) },
      });

      if (!existing) {
        res.status(404).json({
          success: false,
          message: "Admission not found.",
        });
        return;
      }

      if (existing.status !== "ADMITTED") {
        res.status(409).json({
          success: false,
          message: "Only active admissions can be updated.",
        });
        return;
      }

      const data = parsed.data;

      if (data.attendingDoctorId !== undefined) {
        const validationError = await validateAdmissionResources(
          existing.patientId,
          existing.departmentId,
          data.attendingDoctorId,
        );

        if (validationError) {
          res.status(400).json({
            success: false,
            message: validationError,
          });
          return;
        }
      }

      const admission = await prisma.admission.update({
        where: { id: existing.id },
        data,
        include: admissionInclude,
      });

      await managementAudit(
        "ADMISSION_UPDATED",
        req,
        "Admission",
        admission.id,
      );

      res.json({
        success: true,
        message: "Admission updated successfully.",
        data: admission,
      });
    } catch (error) {
      console.error("Update admission error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to update admission.",
      });
    }
  },
);

// TRANSFER PATIENT TO ANOTHER DEPARTMENT
app.patch(
  "/api/admissions/:id/transfer",
  authenticate,
  admissionPermission("update"),
  async (req: Request, res: Response) => {
    try {
      const parsed = admissionTransferSchema.safeParse(req.body);

      if (!parsed.success) {
        res.status(400).json({
          success: false,
          message: "Invalid transfer information.",
          errors: parsed.error.flatten(),
        });
        return;
      }

      const existing = await prisma.admission.findUnique({
        where: { id: String(req.params.id) },
      });

      if (!existing) {
        res.status(404).json({
          success: false,
          message: "Admission not found.",
        });
        return;
      }

      if (existing.status !== "ADMITTED") {
        res.status(409).json({
          success: false,
          message: "Only active admissions can be transferred.",
        });
        return;
      }

      const data = parsed.data;

      if (data.departmentId === existing.departmentId) {
        res.status(400).json({
          success: false,
          message: "The destination department must be different.",
        });
        return;
      }

      const validationError = await validateAdmissionResources(
        existing.patientId,
        data.departmentId,
        data.attendingDoctorId,
      );

      if (validationError) {
        res.status(400).json({
          success: false,
          message: validationError,
        });
        return;
      }

      const result = await prisma.$transaction(async (tx) => {
        await tx.admission.update({
          where: { id: existing.id },
          data: { status: "TRANSFERRED" },
        });

        return tx.admission.create({
          data: {
            admissionNo: generateAdmissionNumber(),
            patientId: existing.patientId,
            departmentId: data.departmentId,
            attendingDoctorId: data.attendingDoctorId ?? null,
            reason: data.reason ?? existing.reason,
            bedNumber: data.bedNumber ?? null,
            admittedAt: new Date(),
          },
          include: admissionInclude,
        });
      });

      await managementAudit(
        "ADMISSION_TRANSFERRED",
        req,
        "Admission",
        existing.id,
      );

      await managementAudit(
        "ADMISSION_CREATED_AFTER_TRANSFER",
        req,
        "Admission",
        result.id,
      );

      res.status(201).json({
        success: true,
        message: "Patient transferred successfully.",
        data: result,
      });
    } catch (error) {
      console.error("Transfer admission error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to transfer patient.",
      });
    }
  },
);

// DISCHARGE PATIENT
app.patch(
  "/api/admissions/:id/discharge",
  authenticate,
  admissionPermission("update"),
  async (req: Request, res: Response) => {
    try {
      const parsed = admissionDischargeSchema.safeParse(req.body);

      if (!parsed.success) {
        res.status(400).json({
          success: false,
          message: "Invalid discharge information.",
          errors: parsed.error.flatten(),
        });
        return;
      }

      const existing = await prisma.admission.findUnique({
        where: { id: String(req.params.id) },
      });

      if (!existing) {
        res.status(404).json({
          success: false,
          message: "Admission not found.",
        });
        return;
      }

      if (existing.status !== "ADMITTED") {
        res.status(409).json({
          success: false,
          message: "Only active admissions can be discharged.",
        });
        return;
      }

      const dischargedAt = parsed.data.dischargedAt
        ? new Date(parsed.data.dischargedAt)
        : new Date();

      if (dischargedAt < existing.admittedAt) {
        res.status(400).json({
          success: false,
          message: "Discharge date cannot be before admission date.",
        });
        return;
      }

      const admission = await prisma.admission.update({
        where: { id: existing.id },
        data: {
          status: "DISCHARGED",
          dischargedAt,
        },
        include: admissionInclude,
      });

      await managementAudit(
        "ADMISSION_DISCHARGED",
        req,
        "Admission",
        admission.id,
      );

      res.json({
        success: true,
        message: "Patient discharged successfully.",
        data: admission,
      });
    } catch (error) {
      console.error("Discharge admission error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to discharge patient.",
      });
    }
  },
);

const appointmentCreateSchema = z.object({
  patientId: z.string().uuid(),
  doctorId: z.string().uuid(),
  departmentId: z.string().uuid(),
  scheduledAt: z.string().datetime(),
  durationMinutes: z.coerce.number().int().min(10).max(240).default(30),
  reason: z.string().trim().max(500).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
});

const appointmentUpdateSchema = appointmentCreateSchema.partial();

const appointmentStatusSchema = z.object({
  status: z.enum([
    "SCHEDULED",
    "CHECKED_IN",
    "IN_PROGRESS",
    "COMPLETED",
    "CANCELLED",
    "NO_SHOW",
  ]),
});

function appointmentPermission(mode: "read" | "write") {
  return (req: Request, res: Response, next: NextFunction) => {
    const permissions = (req as AuthRequest).auth?.permissions ?? [];

    const allowed = mode === "read"
      ? ["appointments.read", "appointments.manage", "appointments.update"]
      : ["appointments.manage", "appointments.update"];

    if (!allowed.some((permission) => permissions.includes(permission))) {
      res.status(403).json({
        success: false,
        message: "You do not have permission to perform this action.",
      });
      return;
    }

    next();
  };
}

const appointmentInclude = {
  patient: {
    select: {
      id: true,
      patientNo: true,
      firstName: true,
      lastName: true,
      phone: true,
    },
  },
  doctor: {
    include: {
      employee: {
        select: {
          firstName: true,
          lastName: true,
          employeeNo: true,
          status: true,
        },
      },
    },
  },
  department: {
    select: {
      id: true,
      code: true,
      name: true,
    },
  },
};

async function validateAppointmentResources(
  patientId: string,
  doctorId: string,
  departmentId: string,
) {
  const [patient, doctor, department] = await Promise.all([
    prisma.patient.findUnique({ where: { id: patientId } }),
    prisma.doctor.findUnique({
      where: { id: doctorId },
      include: { employee: true },
    }),
    prisma.department.findUnique({ where: { id: departmentId } }),
  ]);

  if (!patient || patient.status !== "ACTIVE") {
    return "The selected patient does not exist or is inactive.";
  }

  if (!doctor || doctor.employee.status !== "ACTIVE") {
    return "The selected doctor does not exist or is inactive.";
  }

  if (doctor.departmentId !== departmentId) {
    return "The selected doctor does not belong to this department.";
  }

  if (!department) {
    return "The selected department does not exist.";
  }

  return null;
}

async function findAppointmentConflict(
  doctorId: string,
  patientId: string,
  scheduledAt: Date,
  durationMinutes: number,
  excludeId?: string,
) {
  const candidateEnd = new Date(
    scheduledAt.getTime() + durationMinutes * 60_000,
  );

  const earliestPossibleStart = new Date(
    scheduledAt.getTime() - 240 * 60_000,
  );

  const existing = await prisma.appointment.findMany({
    where: {
      status: { notIn: ["CANCELLED", "COMPLETED", "NO_SHOW"] },
      scheduledAt: {
        gte: earliestPossibleStart,
        lt: candidateEnd,
      },
      ...(excludeId ? { id: { not: excludeId } } : {}),
      OR: [{ doctorId }, { patientId }],
    },
    select: {
      id: true,
      doctorId: true,
      patientId: true,
      scheduledAt: true,
      durationMinutes: true,
    },
  });

  for (const item of existing) {
    const existingEnd = new Date(
      item.scheduledAt.getTime() + item.durationMinutes * 60_000,
    );

    const overlaps =
      scheduledAt < existingEnd && candidateEnd > item.scheduledAt;

    if (overlaps && item.doctorId === doctorId) {
      return "This doctor already has an appointment during the selected time.";
    }

    if (overlaps && item.patientId === patientId) {
      return "This patient already has an appointment during the selected time.";
    }
  }

  return null;
}

// List and search departments
app.get(
  "/api/departments",
  authenticate,
  requirePermission("departments.read"),
  async (req, res) => {
    try {
      const search = typeof req.query.search === "string"
        ? req.query.search.trim() : "";

      const departments = await prisma.department.findMany({
        where: search ? {
          OR: [
            { code: { contains: search, mode: "insensitive" } },
            { name: { contains: search, mode: "insensitive" } },
          ],
        } : {},
        include: {
          _count: { select: { employees: true, doctors: true } },
        },
        orderBy: { name: "asc" },
      });

      res.json({ success: true, data: departments });
    } catch (error) {
      console.error("Department listing failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve departments.",
      });
    }
  },
);

// Create department
app.post(
  "/api/departments",
  authenticate,
  requirePermission("departments.manage"),
  async (req, res) => {
    const parsed = departmentSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Please check the department details.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    try {
      const department = await prisma.department.create({
        data: {
          code: parsed.data.code,
          name: parsed.data.name,
          description: parsed.data.description || null,
        },
      });

      await managementAudit(
        "DEPARTMENT_CREATED", req, "DEPARTMENT", department.id,
      );

      res.status(201).json({
        success: true,
        message: "Department created successfully.",
        data: department,
      });
    } catch (error) {
      if (
        typeof error === "object" && error !== null &&
        "code" in error && error.code === "P2002"
      ) {
        res.status(409).json({
          success: false,
          message: "Department code or name already exists.",
        });
        return;
      }

      console.error("Department creation failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to create department.",
      });
    }
  },
);

// Update department
app.patch(
  "/api/departments/:id",
  authenticate,
  requirePermission("departments.manage"),
  async (req, res) => {
    const parsed = departmentUpdateSchema.safeParse(req.body);
    const departmentId = Array.isArray(req.params.id)
      ? req.params.id[0] : req.params.id;

    if (
      !parsed.success ||
      Object.keys(parsed.success ? parsed.data : {}).length === 0 ||
      !departmentId
    ) {
      res.status(400).json({
        success: false,
        message: "Provide valid department details.",
        errors: parsed.success ? undefined : parsed.error.flatten(),
      });
      return;
    }

    try {
      const department = await prisma.department.update({
        where: { id: departmentId },
        data: {
          ...(parsed.data.code !== undefined
            ? { code: parsed.data.code } : {}),
          ...(parsed.data.name !== undefined
            ? { name: parsed.data.name } : {}),
          ...(parsed.data.description !== undefined
            ? { description: parsed.data.description } : {}),
        },
      });

      await managementAudit(
        "DEPARTMENT_UPDATED", req, "DEPARTMENT", department.id,
      );

      res.json({
        success: true,
        message: "Department updated successfully.",
        data: department,
      });
    } catch (error) {
      if (
        typeof error === "object" && error !== null &&
        "code" in error && error.code === "P2002"
      ) {
        res.status(409).json({
          success: false,
          message: "Department code or name already exists.",
        });
        return;
      }

      if (
        typeof error === "object" && error !== null &&
        "code" in error && error.code === "P2025"
      ) {
        res.status(404).json({
          success: false,
          message: "Department not found.",
        });
        return;
      }

      console.error("Department update failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to update department.",
      });
    }
  },
);

// ================= DOCTOR MANAGEMENT =================

// List and search doctors
app.get(
  "/api/doctors",
  authenticate,
  requirePermission("doctors.read"),
  async (req, res) => {
    try {
      const search = typeof req.query.search === "string"
        ? req.query.search.trim() : "";
      const departmentId = typeof req.query.departmentId === "string"
        ? req.query.departmentId : undefined;

      const doctors = await prisma.doctor.findMany({
        where: {
          ...(departmentId ? { departmentId } : {}),
          ...(search ? {
            OR: [
              { licenseNumber: { contains: search, mode: "insensitive" } },
              { specialization: { contains: search, mode: "insensitive" } },
              { employee: { firstName: { contains: search, mode: "insensitive" } } },
              { employee: { lastName: { contains: search, mode: "insensitive" } } },
              { employee: { employeeNo: { contains: search, mode: "insensitive" } } },
            ],
          } : {}),
        },
        include: {
          employee: true,
          department: true,
        },
        orderBy: { createdAt: "desc" },
      });

      res.json({ success: true, data: doctors });
    } catch (error) {
      console.error("Doctor listing failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve doctors.",
      });
    }
  },
);

// Register employee and doctor together
app.post(
  "/api/doctors",
  authenticate,
  requirePermission("doctors.manage"),
  async (req, res) => {
    const parsed = doctorSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Please check the doctor details.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    try {
      const data = parsed.data;

      if (data.departmentId) {
        const department = await prisma.department.findUnique({
          where: { id: data.departmentId },
          select: { id: true },
        });

        if (!department) {
          res.status(400).json({
            success: false,
            message: "Selected department does not exist.",
          });
          return;
        }
      }

      const doctor = await prisma.$transaction(async (tx) => {
        const employee = await tx.employee.create({
          data: {
            employeeNo: data.employeeNo,
            firstName: data.firstName,
            lastName: data.lastName,
            email: data.email || null,
            phone: data.phone || null,
            jobTitle: "Doctor",
            status: data.status,
            hiredAt: data.hiredAt ? new Date(data.hiredAt) : null,
            departmentId: data.departmentId || null,
          },
        });

        return tx.doctor.create({
          data: {
            employeeId: employee.id,
            departmentId: data.departmentId || null,
            licenseNumber: data.licenseNumber,
            specialization: data.specialization || null,
            consultationFee: data.consultationFee,
          },
          include: {
            employee: true,
            department: true,
          },
        });
      });

      await managementAudit(
        "DOCTOR_REGISTERED", req, "DOCTOR", doctor.id,
      );

      res.status(201).json({
        success: true,
        message: "Doctor registered successfully.",
        data: doctor,
      });
    } catch (error) {
      if (
        typeof error === "object" && error !== null &&
        "code" in error && error.code === "P2002"
      ) {
        res.status(409).json({
          success: false,
          message: "Employee number, email or medical license already exists.",
        });
        return;
      }

      console.error("Doctor registration failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to register doctor.",
      });
    }
  },
);

// Retrieve one doctor
app.get(
  "/api/doctors/:id",
  authenticate,
  requirePermission("doctors.read"),
  async (req, res) => {
    const doctorId = Array.isArray(req.params.id)
      ? req.params.id[0] : req.params.id;

    if (!doctorId) {
      res.status(400).json({
        success: false,
        message: "Invalid doctor identifier.",
      });
      return;
    }

    try {
      const doctor = await prisma.doctor.findUnique({
        where: { id: doctorId },
        include: {
          employee: true,
          department: true,
        },
      });

      if (!doctor) {
        res.status(404).json({
          success: false,
          message: "Doctor not found.",
        });
        return;
      }

      res.json({ success: true, data: doctor });
    } catch (error) {
      console.error("Doctor retrieval failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve doctor.",
      });
    }
  },
);

// Update doctor and linked employee
app.patch(
  "/api/doctors/:id",
  authenticate,
  requirePermission("doctors.manage"),
  async (req, res) => {
    const parsed = doctorUpdateSchema.safeParse(req.body);
    const doctorId = Array.isArray(req.params.id)
      ? req.params.id[0] : req.params.id;

    if (
      !parsed.success ||
      Object.keys(parsed.success ? parsed.data : {}).length === 0 ||
      !doctorId
    ) {
      res.status(400).json({
        success: false,
        message: "Provide valid doctor details to update.",
        errors: parsed.success ? undefined : parsed.error.flatten(),
      });
      return;
    }

    try {
      const data = parsed.data;

      const existing = await prisma.doctor.findUnique({
        where: { id: doctorId },
        select: { id: true, employeeId: true },
      });

      if (!existing) {
        res.status(404).json({
          success: false,
          message: "Doctor not found.",
        });
        return;
      }

      if (data.departmentId) {
        const department = await prisma.department.findUnique({
          where: { id: data.departmentId },
          select: { id: true },
        });

        if (!department) {
          res.status(400).json({
            success: false,
            message: "Selected department does not exist.",
          });
          return;
        }
      }

      const doctor = await prisma.$transaction(async (tx) => {
        await tx.employee.update({
          where: { id: existing.employeeId },
          data: {
            ...(data.employeeNo !== undefined
              ? { employeeNo: data.employeeNo } : {}),
            ...(data.firstName !== undefined
              ? { firstName: data.firstName } : {}),
            ...(data.lastName !== undefined
              ? { lastName: data.lastName } : {}),
            ...(data.email !== undefined
              ? { email: data.email || null } : {}),
            ...(data.phone !== undefined
              ? { phone: data.phone || null } : {}),
            ...(data.status !== undefined
              ? { status: data.status } : {}),
            ...(data.hiredAt !== undefined
              ? { hiredAt: data.hiredAt ? new Date(data.hiredAt) : null } : {}),
            ...(data.departmentId !== undefined
              ? { departmentId: data.departmentId || null } : {}),
          },
        });

        return tx.doctor.update({
          where: { id: doctorId },
          data: {
            ...(data.departmentId !== undefined
              ? { departmentId: data.departmentId || null } : {}),
            ...(data.licenseNumber !== undefined
              ? { licenseNumber: data.licenseNumber } : {}),
            ...(data.specialization !== undefined
              ? { specialization: data.specialization || null } : {}),
            ...(data.consultationFee !== undefined
              ? { consultationFee: data.consultationFee } : {}),
          },
          include: {
            employee: true,
            department: true,
          },
        });
      });

      await managementAudit(
        "DOCTOR_UPDATED", req, "DOCTOR", doctor.id,
      );

      res.json({
        success: true,
        message: "Doctor updated successfully.",
        data: doctor,
      });
    } catch (error) {
      if (
        typeof error === "object" && error !== null &&
        "code" in error && error.code === "P2002"
      ) {
        res.status(409).json({
          success: false,
          message: "Employee number, email or medical license already exists.",
        });
        return;
      }

      console.error("Doctor update failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to update doctor.",
      });
    }
  },
);
// ============================================
// APPOINTMENT MANAGEMENT API
// ============================================

// List and search appointments
app.get(
  "/api/appointments",
  authenticate,
  appointmentPermission("read"),
  async (req, res) => {
    try {
      const search = String(req.query.search ?? "").trim();
      const status = String(req.query.status ?? "").trim();
      const doctorId = String(req.query.doctorId ?? "").trim();
      const patientId = String(req.query.patientId ?? "").trim();
      const from = String(req.query.from ?? "").trim();
      const to = String(req.query.to ?? "").trim();

      const validStatuses = [
        "SCHEDULED",
        "CHECKED_IN",
        "IN_PROGRESS",
        "COMPLETED",
        "CANCELLED",
        "NO_SHOW",
      ] as const;

      if (status && !validStatuses.includes(status as typeof validStatuses[number])) {
        res.status(400).json({
          success: false,
          message: "Invalid appointment status.",
        });
        return;
      }

      const dateFilter: { gte?: Date; lte?: Date } = {};

      if (from) {
        const fromDate = new Date(from);
        if (Number.isNaN(fromDate.getTime())) {
          res.status(400).json({
            success: false,
            message: "Invalid start date filter.",
          });
          return;
        }
        dateFilter.gte = fromDate;
      }

      if (to) {
        const toDate = new Date(to);
        if (Number.isNaN(toDate.getTime())) {
          res.status(400).json({
            success: false,
            message: "Invalid end date filter.",
          });
          return;
        }
        dateFilter.lte = toDate;
      }

      if (
        dateFilter.gte &&
        dateFilter.lte &&
        dateFilter.gte > dateFilter.lte
      ) {
        res.status(400).json({
          success: false,
          message: "The start date must be before the end date.",
        });
        return;
      }

      const appointments = await prisma.appointment.findMany({
        where: {
          ...(status ? { status: status as typeof validStatuses[number] } : {}),
          ...(doctorId ? { doctorId } : {}),
          ...(patientId ? { patientId } : {}),
          ...(Object.keys(dateFilter).length
            ? { scheduledAt: dateFilter }
            : {}),
          ...(search
            ? {
              OR: [
                {
                  patient: {
                    is: {
                      firstName: { contains: search, mode: "insensitive" },
                    },
                  },
                },
                {
                  patient: {
                    is: {
                      lastName: { contains: search, mode: "insensitive" },
                    },
                  },
                },
                {
                  patient: {
                    is: {
                      patientNo: { contains: search, mode: "insensitive" },
                    },
                  },
                },
                {
                  doctor: {
                    is: {
                      employee: {
                        is: {
                          firstName: { contains: search, mode: "insensitive" },
                        },
                      },
                    },
                  },
                },
                {
                  doctor: {
                    is: {
                      employee: {
                        is: {
                          lastName: { contains: search, mode: "insensitive" },
                        },
                      },
                    },
                  },
                },
                {
                  department: {
                    is: {
                      name: { contains: search, mode: "insensitive" },
                    },
                  },
                },
              ],
            }
            : {}),
        },
        include: appointmentInclude,
        orderBy: { scheduledAt: "asc" },
        take: 200,
      });

      res.json({
        success: true,
        data: appointments,
      });
    } catch (error) {
      console.error("Appointment listing failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve appointments.",
      });
    }
  },
);

// Retrieve one appointment
app.get(
  "/api/appointments/:id",
  authenticate,
  appointmentPermission("read"),
  async (req, res) => {
    const appointmentId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (!appointmentId) {
      res.status(400).json({
        success: false,
        message: "Invalid appointment identifier.",
      });
      return;
    }

    try {
      const appointment = await prisma.appointment.findUnique({
        where: { id: appointmentId },
        include: appointmentInclude,
      });

      if (!appointment) {
        res.status(404).json({
          success: false,
          message: "Appointment not found.",
        });
        return;
      }

      res.json({
        success: true,
        data: appointment,
      });
    } catch (error) {
      console.error("Appointment retrieval failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve appointment.",
      });
    }
  },
);

// Create appointment
app.post(
  "/api/appointments",
  authenticate,
  requirePermission("appointments.manage"),
  async (req, res) => {
    const parsed = appointmentCreateSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Please provide valid appointment details.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    try {
      const data = parsed.data;
      const scheduledAt = new Date(data.scheduledAt);

      if (scheduledAt <= new Date()) {
        res.status(400).json({
          success: false,
          message: "Appointments must be scheduled for a future date and time.",
        });
        return;
      }

      const resourceError = await validateAppointmentResources(
        data.patientId,
        data.doctorId,
        data.departmentId,
      );

      if (resourceError) {
        res.status(400).json({
          success: false,
          message: resourceError,
        });
        return;
      }

      const conflict = await findAppointmentConflict(
        data.doctorId,
        data.patientId,
        scheduledAt,
        data.durationMinutes,
      );

      if (conflict) {
        res.status(409).json({
          success: false,
          message: conflict,
        });
        return;
      }

      const auth = (req as AuthRequest).auth;

      if (!auth?.userId) {
        res.status(401).json({
          success: false,
          message: "Authentication is required.",
        });
        return;
      }

      const appointment = await prisma.appointment.create({
        data: {
          patientId: data.patientId,
          doctorId: data.doctorId,
          departmentId: data.departmentId,
          createdById: auth.userId,
          scheduledAt,
          durationMinutes: data.durationMinutes,
          reason: data.reason || null,
          notes: data.notes || null,
        },
        include: appointmentInclude,
      });

      await managementAudit(
        "APPOINTMENT_CREATED",
        req,
        "APPOINTMENT",
        appointment.id,
      );

      res.status(201).json({
        success: true,
        message: "Appointment scheduled successfully.",
        data: appointment,
      });
    } catch (error) {
      console.error("Appointment creation failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to schedule appointment.",
      });
    }
  },
);

// Update or reschedule appointment
app.patch(
  "/api/appointments/:id",
  authenticate,
  appointmentPermission("write"),
  async (req, res) => {
    const appointmentId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    const parsed = appointmentUpdateSchema.safeParse(req.body);

    if (
      !appointmentId ||
      !parsed.success ||
      Object.keys(parsed.success ? parsed.data : {}).length === 0
    ) {
      res.status(400).json({
        success: false,
        message: "Provide valid appointment details to update.",
        errors: parsed.success ? undefined : parsed.error.flatten(),
      });
      return;
    }

    try {
      const existing = await prisma.appointment.findUnique({
        where: { id: appointmentId },
      });

      if (!existing) {
        res.status(404).json({
          success: false,
          message: "Appointment not found.",
        });
        return;
      }

      if (existing.status !== "SCHEDULED") {
        res.status(400).json({
          success: false,
          message: "Only scheduled appointments can be edited or rescheduled.",
        });
        return;
      }

      const data = parsed.data;

      const patientId = data.patientId ?? existing.patientId;
      const doctorId = data.doctorId ?? existing.doctorId;
      const departmentId = data.departmentId ?? existing.departmentId;
      const scheduledAt = data.scheduledAt
        ? new Date(data.scheduledAt)
        : existing.scheduledAt;
      const durationMinutes =
        data.durationMinutes ?? existing.durationMinutes;

      if (scheduledAt <= new Date()) {
        res.status(400).json({
          success: false,
          message: "Appointments must be scheduled for a future date and time.",
        });
        return;
      }

      const resourceError = await validateAppointmentResources(
        patientId,
        doctorId,
        departmentId,
      );

      if (resourceError) {
        res.status(400).json({
          success: false,
          message: resourceError,
        });
        return;
      }

      const conflict = await findAppointmentConflict(
        doctorId,
        patientId,
        scheduledAt,
        durationMinutes,
        appointmentId,
      );

      if (conflict) {
        res.status(409).json({
          success: false,
          message: conflict,
        });
        return;
      }

      const appointment = await prisma.appointment.update({
        where: { id: appointmentId },
        data: {
          patientId,
          doctorId,
          departmentId,
          scheduledAt,
          durationMinutes,
          ...(data.reason !== undefined
            ? { reason: data.reason || null }
            : {}),
          ...(data.notes !== undefined
            ? { notes: data.notes || null }
            : {}),
        },
        include: appointmentInclude,
      });

      await managementAudit(
        "APPOINTMENT_UPDATED",
        req,
        "APPOINTMENT",
        appointment.id,
      );

      res.json({
        success: true,
        message: "Appointment updated successfully.",
        data: appointment,
      });
    } catch (error) {
      console.error("Appointment update failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to update appointment.",
      });
    }
  },
);

// Update appointment status
app.patch(
  "/api/appointments/:id/status",
  authenticate,
  appointmentPermission("write"),
  async (req, res) => {
    const appointmentId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    const parsed = appointmentStatusSchema.safeParse(req.body);

    if (!appointmentId || !parsed.success) {
      res.status(400).json({
        success: false,
        message: "Provide a valid appointment status.",
        errors: parsed.success ? undefined : parsed.error.flatten(),
      });
      return;
    }

    try {
      const existing = await prisma.appointment.findUnique({
        where: { id: appointmentId },
      });

      if (!existing) {
        res.status(404).json({
          success: false,
          message: "Appointment not found.",
        });
        return;
      }

      const transitions: Record<string, string[]> = {
        SCHEDULED: ["CHECKED_IN", "CANCELLED", "NO_SHOW"],
        CHECKED_IN: ["IN_PROGRESS", "CANCELLED"],
        IN_PROGRESS: ["COMPLETED"],
        COMPLETED: [],
        CANCELLED: [],
        NO_SHOW: [],
      };

      const allowedNextStatuses = transitions[existing.status] ?? [];

      if (!allowedNextStatuses.includes(parsed.data.status)) {
        res.status(400).json({
          success: false,
          message: `Cannot change appointment status from ${existing.status} to ${parsed.data.status}.`,
        });
        return;
      }

      const appointment = await prisma.appointment.update({
        where: { id: appointmentId },
        data: { status: parsed.data.status },
        include: appointmentInclude,
      });

      await managementAudit(
        "APPOINTMENT_STATUS_UPDATED",
        req,
        "APPOINTMENT",
        appointment.id,
      );

      res.json({
        success: true,
        message: "Appointment status updated successfully.",
        data: appointment,
      });
    } catch (error) {
      console.error("Appointment status update failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to update appointment status.",
      });
    }
  },
);

// ================= EMR API ROUTES =================

const medicalRecordCreateSchema = z.object({
  patientId: z.string().uuid(),
  doctorId: z.string().uuid().optional(),
  appointmentId: z.string().uuid().optional().nullable(),
  admissionId: z.string().uuid().optional().nullable(),
  diagnosis: z.string().trim().min(1).max(5000),
  treatmentPlan: z.string().trim().max(10000).optional().nullable(),
  notes: z.string().trim().max(10000).optional().nullable(),
});

function medicalRecordPermission(mode: "read" | "write") {
  return (req: Request, res: Response, next: NextFunction) => {
    const auth = (req as AuthRequest).auth;

    if (!auth) {
      res.status(401).json({ success: false, message: "Authentication required." });
      return;
    }

    const allowed = mode === "read"
      ? auth.permissions.includes("medical_records.read") ||
        auth.permissions.includes("medical_records.manage")
      : auth.permissions.includes("medical_records.manage");

    if (!allowed) {
      res.status(403).json({ success: false, message: "You do not have permission to access this operation." });
      return;
    }

    next();
  };
}

const medicalRecordInclude = {
  patient: {
    select: {
      id: true,
      patientNo: true,
      firstName: true,
      lastName: true,
      dateOfBirth: true,
      gender: true,
      bloodGroup: true,
    },
  },
  doctor: {
    select: {
      id: true,
      licenseNumber: true,
      specialization: true,
      employee: {
        select: {
          firstName: true,
          lastName: true,
          employeeNo: true,
        },
      },
    },
  },
  appointment: {
    select: {
      id: true,
      scheduledAt: true,
      status: true,
      reason: true,
    },
  },
  admission: {
    select: {
      id: true,
      admissionNo: true,
      status: true,
      admittedAt: true,
      dischargedAt: true,
    },
  },
};

// List and search medical records.
app.get(
  "/api/medical-records",
  authenticate,
  medicalRecordPermission("read"),
  async (req, res) => {
    try {
      const page = Math.max(1, Number(req.query.page) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
      const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
      const patientId = typeof req.query.patientId === "string" ? req.query.patientId : undefined;

      const where = {
        ...(patientId ? { patientId } : {}),
        ...(search ? {
          OR: [
            { diagnosis: { contains: search, mode: "insensitive" as const } },
            { patient: { patientNo: { contains: search, mode: "insensitive" as const } } },
            { patient: { firstName: { contains: search, mode: "insensitive" as const } } },
            { patient: { lastName: { contains: search, mode: "insensitive" as const } } },
            { doctor: { employee: { firstName: { contains: search, mode: "insensitive" as const } } } },
            { doctor: { employee: { lastName: { contains: search, mode: "insensitive" as const } } } },
          ],
        } : {}),
      };

      const [records, total] = await prisma.$transaction([
        prisma.medicalRecord.findMany({
          where,
          include: medicalRecordInclude,
          orderBy: { recordedAt: "desc" },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        prisma.medicalRecord.count({ where }),
      ]);

      res.json({
        success: true,
        data: records,
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.ceil(total / pageSize),
        },
      });
    } catch (error) {
      console.error("Medical record listing failed:", error);
      res.status(500).json({ success: false, message: "Unable to retrieve medical records." });
    }
  },
);

// Retrieve a patient's medical history.
app.get(
  "/api/patients/:id/medical-records",
  authenticate,
  medicalRecordPermission("read"),
  async (req, res) => {
    const patientId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    if (!patientId) {
      res.status(400).json({ success: false, message: "Invalid patient identifier." });
      return;
    }

    try {
      const patient = await prisma.patient.findUnique({
        where: { id: patientId },
        select: { id: true, patientNo: true, firstName: true, lastName: true },
      });

      if (!patient) {
        res.status(404).json({ success: false, message: "Patient not found." });
        return;
      }

      const records = await prisma.medicalRecord.findMany({
        where: { patientId },
        include: medicalRecordInclude,
        orderBy: { recordedAt: "desc" },
      });

      await patientAudit("PATIENT_MEDICAL_HISTORY_VIEWED", req, patientId);

      res.json({
        success: true,
        data: { patient, records },
      });
    } catch (error) {
      console.error("Patient medical history retrieval failed:", error);
      res.status(500).json({ success: false, message: "Unable to retrieve patient medical history." });
    }
  },
);

// Retrieve one medical record.
app.get(
  "/api/medical-records/:id",
  authenticate,
  medicalRecordPermission("read"),
  async (req, res) => {
    const recordId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    if (!recordId) {
      res.status(400).json({ success: false, message: "Invalid medical record identifier." });
      return;
    }

    try {
      const record = await prisma.medicalRecord.findUnique({
        where: { id: recordId },
        include: medicalRecordInclude,
      });

      if (!record) {
        res.status(404).json({ success: false, message: "Medical record not found." });
        return;
      }

      await patientAudit("MEDICAL_RECORD_VIEWED", req, record.patientId);

      res.json({ success: true, data: record });
    } catch (error) {
      console.error("Medical record retrieval failed:", error);
      res.status(500).json({ success: false, message: "Unable to retrieve medical record." });
    }
  },
);

// Create a medical record.
app.post(
  "/api/medical-records",
  authenticate,
  medicalRecordPermission("write"),
  async (req, res) => {
    const parsed = medicalRecordCreateSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Please provide valid medical record details.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    try {
      const auth = (req as AuthRequest).auth;

      if (!auth) {
        res.status(401).json({ success: false, message: "Authentication required." });
        return;
      }

      const data = parsed.data;
      let doctorId = data.doctorId;

      // A doctor must always create records under their own profile.
      if (auth.roles.includes("DOCTOR")) {
        const ownDoctor = await prisma.doctor.findFirst({
          where: {
            employee: { userId: auth.userId },
          },
          select: {
            id: true,
            employee: { select: { status: true } },
          },
        });

        if (!ownDoctor || ownDoctor.employee.status !== "ACTIVE") {
          res.status(403).json({
            success: false,
            message: "No active doctor profile is linked to this account.",
          });
          return;
        }

        if (doctorId && doctorId !== ownDoctor.id) {
          res.status(403).json({
            success: false,
            message: "Doctors can only create records under their own profile.",
          });
          return;
        }

        doctorId = ownDoctor.id;
      }

      if (!doctorId) {
        res.status(400).json({
          success: false,
          message: "A doctor must be selected for this medical record.",
        });
        return;
      }

      const [patient, doctor] = await Promise.all([
        prisma.patient.findUnique({
          where: { id: data.patientId },
          select: { id: true },
        }),
        prisma.doctor.findUnique({
          where: { id: doctorId },
          select: {
            id: true,
            employee: { select: { status: true } },
          },
        }),
      ]);

      if (!patient) {
        res.status(404).json({ success: false, message: "Patient not found." });
        return;
      }

      if (!doctor || doctor.employee.status !== "ACTIVE") {
        res.status(400).json({
          success: false,
          message: "The selected doctor does not have an active employee profile.",
        });
        return;
      }

      if (data.appointmentId) {
        const appointment = await prisma.appointment.findUnique({
          where: { id: data.appointmentId },
          select: { id: true, patientId: true, doctorId: true, status: true },
        });

        if (!appointment) {
          res.status(404).json({ success: false, message: "Appointment not found." });
          return;
        }

        if (
          appointment.patientId !== data.patientId ||
          appointment.doctorId !== doctorId
        ) {
          res.status(400).json({
            success: false,
            message: "The appointment must belong to the selected patient and doctor.",
          });
          return;
        }

        if (appointment.status !== "COMPLETED") {
          res.status(400).json({
            success: false,
            message: "A medical record can only be linked to a completed appointment.",
          });
          return;
        }

        const existingRecord = await prisma.medicalRecord.findUnique({
          where: { appointmentId: data.appointmentId },
          select: { id: true },
        });

        if (existingRecord) {
          res.status(409).json({
            success: false,
            message: "A medical record already exists for this appointment.",
          });
          return;
        }
      }

      if (data.admissionId) {
        const admission = await prisma.admission.findUnique({
          where: { id: data.admissionId },
          select: { id: true, patientId: true },
        });

        if (!admission) {
          res.status(404).json({ success: false, message: "Admission not found." });
          return;
        }

        if (admission.patientId !== data.patientId) {
          res.status(400).json({
            success: false,
            message: "The admission must belong to the selected patient.",
          });
          return;
        }
      }

      const record = await prisma.medicalRecord.create({
        data: {
          patientId: data.patientId,
          doctorId,
          appointmentId: data.appointmentId || null,
          admissionId: data.admissionId || null,
          diagnosis: data.diagnosis,
          treatmentPlan: data.treatmentPlan || null,
          notes: data.notes || null,
        },
        include: medicalRecordInclude,
      });

      await managementAudit(
        "MEDICAL_RECORD_CREATED",
        req,
        "MEDICAL_RECORD",
        record.id,
      );

      res.status(201).json({
        success: true,
        message: "Medical record created successfully.",
        data: record,
      });
    } catch (error) {
      console.error("Medical record creation failed:", error);

      res.status(500).json({
        success: false,
        message: "Unable to create medical record.",
      });
    }
  },
);

// ================= END EMR API ROUTES =================


// ==========================================
// LABORATORY MANAGEMENT
// ==========================================

function laboratoryPermission(mode: "read" | "create" | "update" | "manage" | "results") {
  return (req: Request, res: Response, next: NextFunction) => {
    const permissions = (req as AuthRequest).auth?.permissions ?? [];

    const allowed: Record<typeof mode, string[]> = {
      read: ["laboratory.read", "laboratory.manage"],
      create: ["laboratory.create", "laboratory.manage"],
      update: ["laboratory.update", "laboratory.manage"],
      manage: ["laboratory.manage"],
      results: ["laboratory.results.enter", "laboratory.manage"],
    };

    if (!allowed[mode].some((permission) => permissions.includes(permission))) {
      res.status(403).json({
        success: false,
        message: "You do not have permission to perform this action.",
      });
      return;
    }

    next();
  };
}

// ==========================================
// PHARMACY MANAGEMENT
// ==========================================

function pharmacyPermission(mode: "read" | "manage" | "dispense") {
  return (req: Request, res: Response, next: NextFunction) => {
    const permissions = (req as AuthRequest).auth?.permissions ?? [];

    const allowed: Record<typeof mode, string[]> = {
      read: ["pharmacy.read", "pharmacy.manage"],
      manage: ["pharmacy.manage"],
      dispense: ["prescriptions.dispense", "pharmacy.manage"],
    };

    if (!allowed[mode].some((permission) => permissions.includes(permission))) {
      res.status(403).json({
        success: false,
        message: "You do not have permission to perform this action.",
      });
      return;
    }

    next();
  };
}

function prescriptionPermission(mode: "read" | "dispense") {
  return (req: Request, res: Response, next: NextFunction) => {
    const permissions = (req as AuthRequest).auth?.permissions ?? [];

    const allowed: Record<typeof mode, string[]> = {
      read: [
        "prescriptions.read",
        "prescriptions.dispense",
        "pharmacy.manage",
      ],
      dispense: [
        "prescriptions.dispense",
        "pharmacy.manage",
      ],
    };

    if (!allowed[mode].some((permission) => permissions.includes(permission))) {
      res.status(403).json({
        success: false,
        message: "You do not have permission to perform this action.",
      });
      return;
    }

    next();
  };
}

const medicineCreateSchema = z.object({
  code: z.string().trim().min(2).max(40),
  name: z.string().trim().min(2).max(150),
  genericName: z.string().trim().max(150).optional().nullable(),
  unit: z.string().trim().min(1).max(40),
  reorderLevel: z.number().int().min(0).max(1000000).default(0),
});

const medicineUpdateSchema = medicineCreateSchema.partial().extend({
  isActive: z.boolean().optional(),
});

const medicineBatchCreateSchema = z.object({
  batchNumber: z.string().trim().min(1).max(80),
  expiryDate: z.coerce.date(),
  quantityReceived: z.number().int().positive().max(10000000),
  purchasePrice: z.number().min(0).max(100000000),
  sellingPrice: z.number().min(0).max(100000000),
});

const labTestCreateSchema = z.object({
  code: z.string().trim().min(2).max(30),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).optional().nullable(),
  price: z.number().min(0).max(10000000),
  unit: z.string().trim().max(30).optional().nullable(),
});

const labTestUpdateSchema = labTestCreateSchema.partial().extend({
  isActive: z.boolean().optional(),
});

const labOrderCreateSchema = z.object({
  patientId: z.string().uuid(),
  medicalRecordId: z.string().uuid().optional().nullable(),
  testIds: z.array(z.string().uuid()).min(1).max(30),
});

const labResultSchema = z.object({
  resultValue: z.string().trim().min(1).max(500),
  resultUnit: z.string().trim().max(50).optional().nullable(),
  referenceRange: z.string().trim().max(100).optional().nullable(),
  resultNotes: z.string().trim().max(1000).optional().nullable(),
});

const laboratoryOrderInclude = {
  patient: {
    select: {
      id: true,
      patientNo: true,
      firstName: true,
      lastName: true,
      phone: true,
    },
  },
  requestedBy: {
    include: {
      employee: {
        select: {
          firstName: true,
          lastName: true,
          employeeNo: true,
        },
      },
    },
  },
  medicalRecord: {
    select: {
      id: true,
      diagnosis: true,
      recordedAt: true,
    },
  },
  items: {
    include: {
      labTest: true,
      resultEnteredBy: {
        select: {
          id: true,
          username: true,
        },
      },
    },
  },
};

// Recalculate the parent order status from its test items.
async function refreshLaboratoryOrderStatus(orderId: string) {
  const items = await prisma.labOrderItem.findMany({
    where: { labOrderId: orderId },
    select: { status: true },
  });

  if (items.length === 0) return;

  const statuses = items.map((item) => item.status);

  let status: "REQUESTED" | "SAMPLE_COLLECTED" | "PROCESSING" | "COMPLETED";

  if (statuses.every((value) => value === "COMPLETED")) {
    status = "COMPLETED";
  } else if (statuses.every((value) => value === "REQUESTED")) {
    status = "REQUESTED";
  } else if (statuses.every((value) => value === "REQUESTED" || value === "SAMPLE_COLLECTED")) {
    status = "SAMPLE_COLLECTED";
  } else {
    status = "PROCESSING";
  }

  await prisma.labOrder.update({
    where: { id: orderId },
    data: { status },
  });
}

// ------------------------------
// TEST CATALOGUE
// ------------------------------

app.get(
  "/api/laboratory/tests",
  authenticate,
  laboratoryPermission("read"),
  async (_req, res) => {
    try {
      const tests = await prisma.labTest.findMany({
        orderBy: { name: "asc" },
      });

      res.json({
        success: true,
        data: tests,
      });
    } catch (error) {
      console.error("Laboratory test retrieval failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve laboratory tests.",
      });
    }
  },
);

app.post(
  "/api/laboratory/tests",
  authenticate,
  laboratoryPermission("manage"),
  async (req, res) => {
    const parsed = labTestCreateSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Invalid laboratory test details.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    try {
      const test = await prisma.labTest.create({
        data: {
          ...parsed.data,
          description: parsed.data.description || null,
          unit: parsed.data.unit || null,
        },
      });

      await managementAudit(
        "LAB_TEST_CREATED",
        req,
        "LAB_TEST",
        test.id,
      );

      res.status(201).json({
        success: true,
        message: "Laboratory test created successfully.",
        data: test,
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2002"
      ) {
        res.status(409).json({
          success: false,
          message: "A laboratory test with this code already exists.",
        });
        return;
      }

      console.error("Laboratory test creation failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to create laboratory test.",
      });
    }
  },
);

app.patch(
  "/api/laboratory/tests/:id",
  authenticate,
  laboratoryPermission("manage"),
  async (req, res) => {
    const parsed = labTestUpdateSchema.safeParse(req.body);
    const testId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    if (!parsed.success || !testId || Object.keys(parsed.data ?? {}).length === 0) {
      res.status(400).json({
        success: false,
        message: "Provide valid laboratory test details.",
        errors: parsed.success ? undefined : parsed.error.flatten(),
      });
      return;
    }

    try {
      const test = await prisma.labTest.update({
        where: { id: testId },
        data: {
          ...parsed.data,
          ...(parsed.data.description !== undefined
            ? { description: parsed.data.description || null }
            : {}),
          ...(parsed.data.unit !== undefined
            ? { unit: parsed.data.unit || null }
            : {}),
        },
      });

      await managementAudit(
        "LAB_TEST_UPDATED",
        req,
        "LAB_TEST",
        test.id,
      );

      res.json({
        success: true,
        message: "Laboratory test updated successfully.",
        data: test,
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2025"
      ) {
        res.status(404).json({
          success: false,
          message: "Laboratory test not found.",
        });
        return;
      }

      console.error("Laboratory test update failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to update laboratory test.",
      });
    }
  },
);

// ------------------------------
// LABORATORY ORDERS
// ------------------------------

app.get(
  "/api/laboratory/orders",
  authenticate,
  laboratoryPermission("read"),
  async (_req, res) => {
    try {
      const orders = await prisma.labOrder.findMany({
        include: laboratoryOrderInclude,
        orderBy: { requestedAt: "desc" },
      });

      res.json({
        success: true,
        data: orders,
      });
    } catch (error) {
      console.error("Laboratory order retrieval failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve laboratory orders.",
      });
    }
  },
);

// Doctors create requests using their authenticated Doctor profile.
app.post(
  "/api/laboratory/orders",
  authenticate,
  laboratoryPermission("create"),
  async (req, res) => {
    const parsed = labOrderCreateSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Invalid laboratory order details.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    try {
      const auth = (req as AuthRequest).auth!;

      const employee = await prisma.employee.findUnique({
        where: { userId: auth.userId },
        include: { doctor: true },
      });

      if (!employee?.doctor) {
        res.status(403).json({
          success: false,
          message: "Your account is not linked to a doctor profile.",
        });
        return;
      }

      const patient = await prisma.patient.findUnique({
        where: { id: parsed.data.patientId },
        select: { id: true, status: true },
      });

      if (!patient || patient.status !== "ACTIVE") {
        res.status(404).json({
          success: false,
          message: "Active patient not found.",
        });
        return;
      }

      if (parsed.data.medicalRecordId) {
        const record = await prisma.medicalRecord.findUnique({
          where: { id: parsed.data.medicalRecordId },
          select: { id: true, patientId: true },
        });

        if (!record || record.patientId !== parsed.data.patientId) {
          res.status(400).json({
            success: false,
            message: "The medical record must belong to the selected patient.",
          });
          return;
        }
      }

      const uniqueTestIds = [...new Set(parsed.data.testIds)];

      if (uniqueTestIds.length !== parsed.data.testIds.length) {
        res.status(400).json({
          success: false,
          message: "Duplicate laboratory tests are not allowed in one order.",
        });
        return;
      }

      const tests = await prisma.labTest.findMany({
        where: {
          id: { in: uniqueTestIds },
          isActive: true,
        },
        select: { id: true },
      });

      if (tests.length !== uniqueTestIds.length) {
        res.status(400).json({
          success: false,
          message: "One or more selected laboratory tests are unavailable.",
        });
        return;
      }

      const order = await prisma.labOrder.create({
        data: {
          patientId: parsed.data.patientId,
          requestedByDoctorId: employee.doctor.id,
          medicalRecordId: parsed.data.medicalRecordId || null,
          items: {
            create: uniqueTestIds.map((labTestId) => ({ labTestId })),
          },
        },
        include: laboratoryOrderInclude,
      });

      await managementAudit(
        "LAB_ORDER_CREATED",
        req,
        "LAB_ORDER",
        order.id,
      );

      res.status(201).json({
        success: true,
        message: "Laboratory order created successfully.",
        data: order,
      });
    } catch (error) {
      console.error("Laboratory order creation failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to create laboratory order.",
      });
    }
  },
);

// ------------------------------
// SAMPLE COLLECTION
// ------------------------------

app.patch(
  "/api/laboratory/orders/:orderId/items/:itemId/collect",
  authenticate,
  laboratoryPermission("update"),
  async (req, res) => {
    const orderId = Array.isArray(req.params.orderId)
      ? req.params.orderId[0]
      : req.params.orderId;

    const itemId = Array.isArray(req.params.itemId)
      ? req.params.itemId[0]
      : req.params.itemId;

    if (!orderId || !itemId) {
      res.status(400).json({
        success: false,
        message: "Invalid laboratory order or item identifier.",
      });
      return;
    }

    try {
      const item = await prisma.labOrderItem.findFirst({
        where: { id: itemId, labOrderId: orderId },
        select: { id: true, status: true },
      });

      if (!item) {
        res.status(404).json({
          success: false,
          message: "Laboratory order item not found.",
        });
        return;
      }

      if (item.status !== "REQUESTED") {
        res.status(400).json({
          success: false,
          message: "Only requested tests can be marked as sample collected.",
        });
        return;
      }

      await prisma.labOrderItem.update({
        where: { id: itemId },
        data: {
          status: "SAMPLE_COLLECTED",
          sampleCollectedAt: new Date(),
        },
      });

      await refreshLaboratoryOrderStatus(orderId);

      const order = await prisma.labOrder.findUnique({
        where: { id: orderId },
        include: laboratoryOrderInclude,
      });

      await managementAudit(
        "LAB_SAMPLE_COLLECTED",
        req,
        "LAB_ORDER_ITEM",
        itemId,
      );

      res.json({
        success: true,
        message: "Sample collection recorded successfully.",
        data: order,
      });
    } catch (error) {
      console.error("Laboratory sample collection failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to record sample collection.",
      });
    }
  },
);

// ------------------------------
// ENTER TEST RESULTS
// ------------------------------

app.patch(
  "/api/laboratory/orders/:orderId/items/:itemId/result",
  authenticate,
  laboratoryPermission("results"),
  async (req, res) => {
    const parsed = labResultSchema.safeParse(req.body);

    const orderId = Array.isArray(req.params.orderId)
      ? req.params.orderId[0]
      : req.params.orderId;

    const itemId = Array.isArray(req.params.itemId)
      ? req.params.itemId[0]
      : req.params.itemId;

    if (!parsed.success || !orderId || !itemId) {
      res.status(400).json({
        success: false,
        message: "Provide valid laboratory result details.",
        errors: parsed.success ? undefined : parsed.error.flatten(),
      });
      return;
    }

    try {
      const item = await prisma.labOrderItem.findFirst({
        where: { id: itemId, labOrderId: orderId },
        select: { id: true, status: true },
      });

      if (!item) {
        res.status(404).json({
          success: false,
          message: "Laboratory order item not found.",
        });
        return;
      }

      if (item.status !== "SAMPLE_COLLECTED" && item.status !== "PROCESSING") {
        res.status(400).json({
          success: false,
          message: "A sample must be collected before entering its result.",
        });
        return;
      }

      const auth = (req as AuthRequest).auth!;

      await prisma.labOrderItem.update({
        where: { id: itemId },
        data: {
          ...parsed.data,
          resultUnit: parsed.data.resultUnit || null,
          referenceRange: parsed.data.referenceRange || null,
          resultNotes: parsed.data.resultNotes || null,
          status: "COMPLETED",
          resultEnteredById: auth.userId,
          resultEnteredAt: new Date(),
        },
      });

      await refreshLaboratoryOrderStatus(orderId);

      const order = await prisma.labOrder.findUnique({
        where: { id: orderId },
        include: laboratoryOrderInclude,
      });

      await managementAudit(
        "LAB_RESULT_ENTERED",
        req,
        "LAB_ORDER_ITEM",
        itemId,
      );

      res.json({
        success: true,
        message: "Laboratory result saved successfully.",
        data: order,
      });
    } catch (error) {
      console.error("Laboratory result entry failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to save laboratory result.",
      });
    }
  },
);

// ================= END LABORATORY API ROUTES =================


// ==========================================
// PHARMACY API ROUTES
// ==========================================

const pharmacyMedicineInclude = {
  batches: {
    orderBy: { expiryDate: "asc" as const },
  },
};

// GET /api/pharmacy/medicines
app.get(
  "/api/pharmacy/medicines",
  authenticate,
  pharmacyPermission("read"),
  async (req, res) => {
    try {
      const search =
        typeof req.query.search === "string"
          ? req.query.search.trim()
          : "";

      const medicines = await prisma.medicine.findMany({
        where: search
          ? {
              OR: [
                { code: { contains: search, mode: "insensitive" } },
                { name: { contains: search, mode: "insensitive" } },
                {
                  genericName: {
                    contains: search,
                    mode: "insensitive",
                  },
                },
              ],
            }
          : {},
        include: pharmacyMedicineInclude,
        orderBy: { name: "asc" },
      });

      const data = medicines.map((medicine) => {
        const totalStock = medicine.batches.reduce(
          (sum, batch) => sum + batch.quantityAvailable,
          0,
        );

        const today = new Date();
        today.setHours(0, 0, 0, 0);

        return {
          ...medicine,
          totalStock,
          lowStock: totalStock <= medicine.reorderLevel,
          expiredBatchCount: medicine.batches.filter(
            (batch) => batch.expiryDate < today,
          ).length,
        };
      });

      res.json({
        success: true,
        data,
      });
    } catch (error) {
      console.error("Medicine retrieval failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve medicines.",
      });
    }
  },
);

// POST /api/pharmacy/medicines
app.post(
  "/api/pharmacy/medicines",
  authenticate,
  pharmacyPermission("manage"),
  async (req, res) => {
    const parsed = medicineCreateSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Invalid medicine details.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    try {
      const medicine = await prisma.medicine.create({
        data: parsed.data,
        include: pharmacyMedicineInclude,
      });

      await managementAudit(
        "MEDICINE_CREATED",
        req,
        "MEDICINE",
        medicine.id,
      );

      res.status(201).json({
        success: true,
        message: "Medicine created successfully.",
        data: medicine,
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2002"
      ) {
        res.status(409).json({
          success: false,
          message: "A medicine with this code already exists.",
        });
        return;
      }

      console.error("Medicine creation failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to create medicine.",
      });
    }
  },
);

// PATCH /api/pharmacy/medicines/:id
app.patch(
  "/api/pharmacy/medicines/:id",
  authenticate,
  pharmacyPermission("manage"),
  async (req, res) => {
    const parsed = medicineUpdateSchema.safeParse(req.body);
    const medicineId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (
      !parsed.success ||
      !medicineId ||
      Object.keys(parsed.data ?? {}).length === 0
    ) {
      res.status(400).json({
        success: false,
        message: "Provide valid medicine details to update.",
        errors: parsed.success ? undefined : parsed.error.flatten(),
      });
      return;
    }

    try {
      const medicine = await prisma.medicine.update({
        where: { id: medicineId },
        data: parsed.data,
        include: pharmacyMedicineInclude,
      });

      await managementAudit(
        "MEDICINE_UPDATED",
        req,
        "MEDICINE",
        medicine.id,
      );

      res.json({
        success: true,
        message: "Medicine updated successfully.",
        data: medicine,
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2025"
      ) {
        res.status(404).json({
          success: false,
          message: "Medicine not found.",
        });
        return;
      }

      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2002"
      ) {
        res.status(409).json({
          success: false,
          message: "A medicine with this code already exists.",
        });
        return;
      }

      console.error("Medicine update failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to update medicine.",
      });
    }
  },
);

// GET /api/pharmacy/inventory
app.get(
  "/api/pharmacy/inventory",
  authenticate,
  pharmacyPermission("read"),
  async (_req, res) => {
    try {
      const batches = await prisma.medicineBatch.findMany({
        where: {
          quantityAvailable: { gt: 0 },
        },
        include: {
          medicine: {
            select: {
              id: true,
              code: true,
              name: true,
              genericName: true,
              unit: true,
              reorderLevel: true,
              isActive: true,
            },
          },
        },
        orderBy: [
          { expiryDate: "asc" },
          { medicine: { name: "asc" } },
        ],
      });

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      res.json({
        success: true,
        data: {
          batches,
          summary: {
            totalBatches: batches.length,
            expiredBatches: batches.filter(
              (batch) => batch.expiryDate < today,
            ).length,
            expiringWithin30Days: batches.filter((batch) => {
              const limit = new Date(today);
              limit.setDate(limit.getDate() + 30);

              return (
                batch.expiryDate >= today &&
                batch.expiryDate <= limit
              );
            }).length,
          },
        },
      });
    } catch (error) {
      console.error("Inventory retrieval failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve inventory.",
      });
    }
  },
);

// POST /api/pharmacy/medicines/:id/batches
app.post(
  "/api/pharmacy/medicines/:id/batches",
  authenticate,
  pharmacyPermission("manage"),
  async (req, res) => {
    const parsed = medicineBatchCreateSchema.safeParse(req.body);
    const medicineId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (!parsed.success || !medicineId) {
      res.status(400).json({
        success: false,
        message: "Invalid stock batch details.",
        errors: parsed.success ? undefined : parsed.error.flatten(),
      });
      return;
    }

    const data = parsed.data;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    if (data.expiryDate < today) {
      res.status(400).json({
        success: false,
        message: "Cannot receive a batch that has already expired.",
      });
      return;
    }

    try {
      const medicine = await prisma.medicine.findUnique({
        where: { id: medicineId },
        select: { id: true, isActive: true },
      });

      if (!medicine) {
        res.status(404).json({
          success: false,
          message: "Medicine not found.",
        });
        return;
      }

      if (!medicine.isActive) {
        res.status(400).json({
          success: false,
          message: "Cannot receive stock for an inactive medicine.",
        });
        return;
      }

      const batch = await prisma.medicineBatch.create({
        data: {
          medicineId,
          batchNumber: data.batchNumber,
          expiryDate: data.expiryDate,
          quantityReceived: data.quantityReceived,
          quantityAvailable: data.quantityReceived,
          purchasePrice: data.purchasePrice,
          sellingPrice: data.sellingPrice,
        },
        include: {
          medicine: {
            select: {
              id: true,
              code: true,
              name: true,
              unit: true,
            },
          },
        },
      });

      await managementAudit(
        "MEDICINE_STOCK_RECEIVED",
        req,
        "MEDICINE_BATCH",
        batch.id,
      );

      res.status(201).json({
        success: true,
        message: "Medicine stock received successfully.",
        data: batch,
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2002"
      ) {
        res.status(409).json({
          success: false,
          message: "This batch number already exists for the medicine.",
        });
        return;
      }

      console.error("Medicine stock receiving failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to receive medicine stock.",
      });
    }
  },
);


// ==========================================
// PHARMACY PRESCRIPTION API ROUTES
// ==========================================

// GET /api/pharmacy/prescriptions
app.get(
  "/api/pharmacy/prescriptions",
  authenticate,
  prescriptionPermission("read"),
  async (_req, res) => {
    try {
      const prescriptions = await prisma.prescription.findMany({
        include: {
          patient: true,
          doctor: true,
          items: {
            include: {
              medicine: true,
            },
          },
        },
        orderBy: {
          issuedAt: "desc",
        },
      });

      res.json({
        success: true,
        data: prescriptions,
      });
    } catch (error) {
      console.error("Prescription retrieval failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve prescriptions.",
      });
    }
  },
);

// GET /api/pharmacy/prescriptions/:id
app.get(
  "/api/pharmacy/prescriptions/:id",
  authenticate,
  prescriptionPermission("read"),
  async (req, res) => {
    const prescriptionId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    try {
      const prescription = await prisma.prescription.findUnique({
        where: { id: prescriptionId },
        include: {
          patient: true,
          doctor: true,
          items: {
            include: {
              medicine: {
                include: {
                  batches: {
                    orderBy: { expiryDate: "asc" },
                  },
                },
              },
            },
          },
        },
      });

      if (!prescription) {
        res.status(404).json({
          success: false,
          message: "Prescription not found.",
        });
        return;
      }

      res.json({
        success: true,
        data: prescription,
      });
    } catch (error) {
      console.error("Prescription details retrieval failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve prescription details.",
      });
    }
  },
);

// POST /api/pharmacy/prescriptions/:id/items/:itemId/dispense
app.post(
  "/api/pharmacy/prescriptions/:id/items/:itemId/dispense",
  authenticate,
  prescriptionPermission("dispense"),
  async (req, res) => {
    const prescriptionId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    const itemId = Array.isArray(req.params.itemId)
      ? req.params.itemId[0]
      : req.params.itemId;

    const dispenseSchema = z.object({
      quantity: z.number().int().positive().max(1000000),
    });

    const parsed = dispenseSchema.safeParse(req.body);

    if (!parsed.success || !prescriptionId || !itemId) {
      res.status(400).json({
        success: false,
        message: "Invalid dispensing details.",
        errors: parsed.success ? undefined : parsed.error.flatten(),
      });
      return;
    }

    const requestedQuantity = parsed.data.quantity;

    try {
      const result = await prisma.$transaction(async (tx) => {
        const prescription = await tx.prescription.findUnique({
          where: { id: prescriptionId },
          include: {
            items: true,
          },
        });

        if (!prescription) {
          throw new Error("PRESCRIPTION_NOT_FOUND");
        }

        if (prescription.status === "CANCELLED") {
          throw new Error("PRESCRIPTION_CANCELLED");
        }

        const item = prescription.items.find(
          (prescriptionItem) => prescriptionItem.id === itemId,
        );

        if (!item) {
          throw new Error("PRESCRIPTION_ITEM_NOT_FOUND");
        }

        const remainingQuantity =
          item.quantity - item.dispensedQuantity;

        if (remainingQuantity <= 0) {
          throw new Error("ITEM_ALREADY_DISPENSED");
        }

        if (requestedQuantity > remainingQuantity) {
          throw new Error("QUANTITY_EXCEEDS_REMAINING");
        }

        const today = new Date();
        today.setHours(0, 0, 0, 0);

        // Use First-Expiry-First-Out (FEFO).
        const batches = await tx.medicineBatch.findMany({
          where: {
            medicineId: item.medicineId,
            expiryDate: { gte: today },
            quantityAvailable: { gt: 0 },
          },
          orderBy: [
            { expiryDate: "asc" },
            { receivedAt: "asc" },
          ],
        });

        const availableQuantity = batches.reduce(
          (total, batch) => total + batch.quantityAvailable,
          0,
        );

        if (availableQuantity < requestedQuantity) {
          throw new Error("INSUFFICIENT_STOCK");
        }

        let remainingToDispense = requestedQuantity;

        for (const batch of batches) {
          if (remainingToDispense <= 0) break;

          const quantityFromBatch = Math.min(
            remainingToDispense,
            batch.quantityAvailable,
          );

          const updateResult = await tx.medicineBatch.updateMany({
            where: {
              id: batch.id,
              quantityAvailable: {
                gte: quantityFromBatch,
              },
            },
            data: {
              quantityAvailable: {
                decrement: quantityFromBatch,
              },
            },
          });

          if (updateResult.count !== 1) {
            throw new Error("STOCK_CHANGED_RETRY");
          }

          remainingToDispense -= quantityFromBatch;
        }

        // Protect against concurrent dispensing of the same item.
        const itemUpdate = await tx.prescriptionItem.updateMany({
          where: {
            id: item.id,
            dispensedQuantity: item.dispensedQuantity,
          },
          data: {
            dispensedQuantity: {
              increment: requestedQuantity,
            },
          },
        });

        if (itemUpdate.count !== 1) {
          throw new Error("ITEM_CHANGED_RETRY");
        }

        const updatedItems = await tx.prescriptionItem.findMany({
          where: { prescriptionId },
        });

        const allDispensed = updatedItems.every(
          (prescriptionItem) =>
            prescriptionItem.dispensedQuantity >= prescriptionItem.quantity,
        );

        const anyDispensed = updatedItems.some(
          (prescriptionItem) => prescriptionItem.dispensedQuantity > 0,
        );

        const newStatus = allDispensed
          ? "DISPENSED"
          : anyDispensed
            ? "PARTIALLY_DISPENSED"
            : "ISSUED";

        const updatedPrescription = await tx.prescription.update({
          where: { id: prescriptionId },
          data: { status: newStatus },
          include: {
            patient: true,
            doctor: true,
            items: {
              include: {
                medicine: true,
              },
            },
          },
        });

        const auth = (req as AuthRequest).auth;

        await tx.auditLog.create({
          data: {
            action: "PRESCRIPTION_ITEM_DISPENSED",
            entityType: "PRESCRIPTION_ITEM",
            entityId: item.id,
            userId: auth?.userId,
            ipAddress: req.ip,
          },
        });

        return updatedPrescription;
      });

      res.json({
        success: true,
        message: "Medicine dispensed successfully.",
        data: result,
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "";

      const clientErrors: Record<string, { status: number; message: string }> = {
        PRESCRIPTION_NOT_FOUND: {
          status: 404,
          message: "Prescription not found.",
        },
        PRESCRIPTION_CANCELLED: {
          status: 400,
          message: "Cannot dispense a cancelled prescription.",
        },
        PRESCRIPTION_ITEM_NOT_FOUND: {
          status: 404,
          message: "Prescription item not found.",
        },
        ITEM_ALREADY_DISPENSED: {
          status: 400,
          message: "This prescription item has already been fully dispensed.",
        },
        QUANTITY_EXCEEDS_REMAINING: {
          status: 400,
          message: "The requested quantity exceeds the remaining prescribed quantity.",
        },
        INSUFFICIENT_STOCK: {
          status: 409,
          message: "Insufficient non-expired stock available.",
        },
        STOCK_CHANGED_RETRY: {
          status: 409,
          message: "Stock changed during dispensing. Please try again.",
        },
        ITEM_CHANGED_RETRY: {
          status: 409,
          message: "Prescription item changed during dispensing. Please refresh and try again.",
        },
      };

      const clientError = clientErrors[errorMessage];

      if (clientError) {
        res.status(clientError.status).json({
          success: false,
          message: clientError.message,
        });
        return;
      }

      console.error("Prescription dispensing failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to dispense prescription.",
      });
    }
  },
);

// ================= END PHARMACY PRESCRIPTION API ROUTES =================


// ================= END PHARMACY API ROUTES =================


const employeeCreateSchema = z.object({
  employeeNo: z.string().trim().min(2).max(30),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(150).optional().nullable(),
  phone: z.string().trim().max(30).optional().nullable(),
  jobTitle: z.string().trim().min(2).max(80)
    .refine((value) => value.toLowerCase() !== "doctor", {
      message: "Register doctors through the Doctors module.",
    }),
  departmentId: z.string().uuid().optional().nullable(),
  hiredAt: z.string()
    .refine((value) => !Number.isNaN(Date.parse(value)), "Invalid hire date.")
    .optional()
    .nullable(),
  status: z.enum(["ACTIVE", "INACTIVE", "ON_LEAVE"]).default("ACTIVE"),
  account: z.object({
    username: z.string().trim().min(3).max(40),
    password: z.string().min(12).max(128),
    roleCode: z.string().min(1),
  }).optional(),
});

const employeeUpdateSchema = z.object({
  firstName: z.string().trim().min(1).max(80).optional(),
  lastName: z.string().trim().min(1).max(80).optional(),
  email: z.string().trim().email().max(150).nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  jobTitle: z.string().trim().min(2).max(80)
    .refine((value) => value.toLowerCase() !== "doctor", {
      message: "Doctor job titles must be managed through the Doctors module.",
    }).optional(),
  departmentId: z.string().uuid().nullable().optional(),
  hiredAt: z.string()
    .refine((value) => !Number.isNaN(Date.parse(value)), "Invalid hire date.")
    .optional()
    .nullable(),
  status: z.enum(["ACTIVE", "INACTIVE", "ON_LEAVE"]).optional(),
}).refine((data) => Object.keys(data).length > 0, {
  message: "Provide at least one field to update.",
});

// List and search employees
app.get(
  "/api/staff",
  authenticate,
  requirePermission("staff.manage"),
  async (req, res) => {
    try {
      const search = String(req.query.search ?? "").trim();

      const employees = await prisma.employee.findMany({
        where: search
          ? {
            OR: [
              { employeeNo: { contains: search, mode: "insensitive" } },
              { firstName: { contains: search, mode: "insensitive" } },
              { lastName: { contains: search, mode: "insensitive" } },
              { email: { contains: search, mode: "insensitive" } },
              { jobTitle: { contains: search, mode: "insensitive" } },
            ],
          }
          : undefined,
        include: {
          department: {
            select: { id: true, name: true },
          },
          user: {
            select: {
              id: true,
              username: true,
              email: true,
              status: true,
              roles: {
                select: {
                  role: {
                    select: { code: true, name: true },
                  },
                },
              },
            },
          },
          doctor: {
            select: { id: true, licenseNumber: true },
          },
        },
        orderBy: { createdAt: "desc" },
      });

      res.json({
        success: true,
        data: employees,
      });
    } catch (error) {
      console.error("Staff listing failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve staff members.",
      });
    }
  },
);

// Register an employee, optionally creating a login account
app.post(
  "/api/staff",
  authenticate,
  requirePermission("staff.manage"),
  async (req, res) => {
    const parsed = employeeCreateSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Please check the employee details.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    try {
      const data = parsed.data;

      if (data.departmentId) {
        const department = await prisma.department.findUnique({
          where: { id: data.departmentId },
          select: { id: true },
        });

        if (!department) {
          res.status(400).json({
            success: false,
            message: "Selected department does not exist.",
          });
          return;
        }
      }

      let passwordHash: string | undefined;
      let roleId: string | undefined;

      if (data.account) {
        const roleCode = data.account.roleCode;

        if (!Object.values(RoleCode).includes(roleCode as RoleCode)) {
          res.status(400).json({
            success: false,
            message: "Invalid staff role.",
          });
          return;
        }

        const role = await prisma.role.findUnique({
          where: { code: roleCode as RoleCode },
          select: { id: true },
        });

        if (!role) {
          res.status(400).json({
            success: false,
            message: "Selected staff role does not exist.",
          });
          return;
        }

        if (!data.email) {
          res.status(400).json({
            success: false,
            message: "An employee email is required when creating a login account.",
          });
          return;
        }

        passwordHash = await bcrypt.hash(data.account.password, 12);
        roleId = role.id;
      }

      const employee = await prisma.$transaction(async (tx) => {
        let userId: string | undefined;

        if (data.account && passwordHash && roleId) {
          const user = await tx.user.create({
            data: {
              username: data.account.username,
              email: data.email!,
              passwordHash,
              roles: {
                create: {
                  role: { connect: { id: roleId } },
                },
              },
            },
            select: { id: true },
          });

          userId = user.id;
        }

        return tx.employee.create({
          data: {
            employeeNo: data.employeeNo,
            firstName: data.firstName,
            lastName: data.lastName,
            email: data.email || null,
            phone: data.phone || null,
            jobTitle: data.jobTitle,
            departmentId: data.departmentId || null,
            hiredAt: data.hiredAt ? new Date(data.hiredAt) : null,
            status: data.status,
            userId: userId ?? null,
          },
          include: {
            department: {
              select: { id: true, name: true },
            },
            user: {
              select: {
                id: true,
                username: true,
                email: true,
                status: true,
              },
            },
          },
        });
      });

      await managementAudit(
        "STAFF_REGISTERED",
        req,
        "EMPLOYEE",
        employee.id,
      );

      res.status(201).json({
        success: true,
        message: "Employee registered successfully.",
        data: employee,
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2002"
      ) {
        res.status(409).json({
          success: false,
          message: "Employee number, email or username already exists.",
        });
        return;
      }

      console.error("Employee registration failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to register employee.",
      });
    }
  },
);

// Update employee details
app.patch(
  "/api/staff/:id",
  authenticate,
  requirePermission("staff.manage"),
  async (req, res) => {
    const parsed = employeeUpdateSchema.safeParse(req.body);
    const employeeId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (!parsed.success || !employeeId) {
      res.status(400).json({
        success: false,
        message: "Provide valid employee details.",
        errors: parsed.success ? undefined : parsed.error.flatten(),
      });
      return;
    }

    try {
      const existing = await prisma.employee.findUnique({
        where: { id: employeeId },
        select: { id: true, doctor: { select: { id: true } } },
      });

      if (!existing) {
        res.status(404).json({
          success: false,
          message: "Employee not found.",
        });
        return;
      }

      if (existing.doctor) {
        res.status(400).json({
          success: false,
          message: "Please update this employee through the Doctors module.",
        });
        return;
      }

      const data = parsed.data;

      if (data.departmentId) {
        const department = await prisma.department.findUnique({
          where: { id: data.departmentId },
          select: { id: true },
        });

        if (!department) {
          res.status(400).json({
            success: false,
            message: "Selected department does not exist.",
          });
          return;
        }
      }

      const employee = await prisma.employee.update({
        where: { id: employeeId },
        data: {
          ...(data.firstName !== undefined
            ? { firstName: data.firstName } : {}),
          ...(data.lastName !== undefined
            ? { lastName: data.lastName } : {}),
          ...(data.email !== undefined
            ? { email: data.email || null } : {}),
          ...(data.phone !== undefined
            ? { phone: data.phone || null } : {}),
          ...(data.jobTitle !== undefined
            ? { jobTitle: data.jobTitle } : {}),
          ...(data.departmentId !== undefined
            ? { departmentId: data.departmentId || null } : {}),
          ...(data.hiredAt !== undefined
            ? { hiredAt: data.hiredAt ? new Date(data.hiredAt) : null } : {}),
          ...(data.status !== undefined
            ? { status: data.status } : {}),
        },
        include: {
          department: {
            select: { id: true, name: true },
          },
          user: {
            select: {
              id: true,
              username: true,
              email: true,
              status: true,
            },
          },
        },
      });

      await managementAudit(
        "STAFF_UPDATED",
        req,
        "EMPLOYEE",
        employee.id,
      );

      res.json({
        success: true,
        message: "Employee updated successfully.",
        data: employee,
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2002"
      ) {
        res.status(409).json({
          success: false,
          message: "Employee email is already in use.",
        });
        return;
      }

      console.error("Employee update failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to update employee.",
      });
    }
  },
);


const attendanceSchema = z.object({
  employeeId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format."),
  checkIn: z.string().datetime().nullable().optional(),
  checkOut: z.string().datetime().nullable().optional(),
  status: z.enum(["PRESENT", "ABSENT", "LATE", "HALF_DAY"]),
}).refine(
  (data) =>
    !data.checkIn ||
    !data.checkOut ||
    new Date(data.checkOut) >= new Date(data.checkIn),
  {
    message: "Check-out must be after check-in.",
    path: ["checkOut"],
  },
);

function parseAttendanceDate(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

// List attendance records, optionally filtered by date
app.get(
  "/api/staff/attendance",
  authenticate,
  requirePermission("staff.manage"),
  async (req, res) => {
    try {
      const date = req.query.date ? String(req.query.date) : undefined;

      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        res.status(400).json({
          success: false,
          message: "Date must use YYYY-MM-DD format.",
        });
        return;
      }

      const attendance = await prisma.employeeAttendance.findMany({
        where: date
          ? { date: parseAttendanceDate(date) }
          : undefined,
        include: {
          employee: {
            select: {
              id: true,
              employeeNo: true,
              firstName: true,
              lastName: true,
              jobTitle: true,
              department: {
                select: { name: true },
              },
            },
          },
        },
        orderBy: [
          { date: "desc" },
          { employee: { firstName: "asc" } },
        ],
      });

      res.json({
        success: true,
        data: attendance,
      });
    } catch (error) {
      console.error("Attendance listing failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve attendance records.",
      });
    }
  },
);

// Record or update attendance for one employee on one date
app.post(
  "/api/staff/attendance",
  authenticate,
  requirePermission("staff.manage"),
  async (req, res) => {
    const parsed = attendanceSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Please check the attendance details.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    try {
      const data = parsed.data;

      const employee = await prisma.employee.findUnique({
        where: { id: data.employeeId },
        select: { id: true },
      });

      if (!employee) {
        res.status(404).json({
          success: false,
          message: "Employee not found.",
        });
        return;
      }

      const attendanceDate = parseAttendanceDate(data.date);

      const attendance = await prisma.employeeAttendance.upsert({
        where: {
          employeeId_date: {
            employeeId: data.employeeId,
            date: attendanceDate,
          },
        },
        create: {
          employeeId: data.employeeId,
          date: attendanceDate,
          checkIn: data.checkIn ? new Date(data.checkIn) : null,
          checkOut: data.checkOut ? new Date(data.checkOut) : null,
          status: data.status,
        },
        update: {
          checkIn: data.checkIn ? new Date(data.checkIn) : null,
          checkOut: data.checkOut ? new Date(data.checkOut) : null,
          status: data.status,
        },
        include: {
          employee: {
            select: {
              id: true,
              employeeNo: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      });

      await managementAudit(
        "STAFF_ATTENDANCE_RECORDED",
        req,
        "EMPLOYEE_ATTENDANCE",
        attendance.id,
      );

      res.status(200).json({
        success: true,
        message: "Attendance saved successfully.",
        data: attendance,
      });
    } catch (error) {
      console.error("Attendance recording failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to save attendance.",
      });
    }
  },
);

// View attendance history for one employee
app.get(
  "/api/staff/:id/attendance",
  authenticate,
  requirePermission("staff.manage"),
  async (req, res) => {
    const employeeId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    try {
      const employee = await prisma.employee.findUnique({
        where: { id: employeeId },
        select: { id: true },
      });

      if (!employee) {
        res.status(404).json({
          success: false,
          message: "Employee not found.",
        });
        return;
      }

      const attendance = await prisma.employeeAttendance.findMany({
        where: { employeeId },
        orderBy: { date: "desc" },
      });

      res.json({
        success: true,
        data: attendance,
      });
    } catch (error) {
      console.error("Employee attendance history failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve attendance history.",
      });
    }
  },
);


const leaveRequestSchema = z.object({
  employeeId: z.string().uuid(),
  leaveType: z.string().trim().min(2).max(60),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().max(500).optional().nullable(),
}).refine(
  (data) => data.startDate <= data.endDate,
  {
    message: "Leave end date must be on or after the start date.",
    path: ["endDate"],
  },
);

const leaveReviewSchema = z.object({
  status: z.enum(["APPROVED", "REJECTED"]),
});

// List leave requests
app.get(
  "/api/staff/leave-requests",
  authenticate,
  requirePermission("staff.manage"),
  async (_req, res) => {
    try {
      const requests = await prisma.leaveRequest.findMany({
        include: {
          employee: {
            select: {
              id: true,
              employeeNo: true,
              firstName: true,
              lastName: true,
              jobTitle: true,
              department: {
                select: { name: true },
              },
            },
          },
          reviewedBy: {
            select: {
              id: true,
              username: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      });

      res.json({
        success: true,
        data: requests,
      });
    } catch (error) {
      console.error("Leave request listing failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve leave requests.",
      });
    }
  },
);

// Submit a leave request
app.post(
  "/api/staff/leave-requests",
  authenticate,
  requirePermission("staff.manage"),
  async (req, res) => {
    const parsed = leaveRequestSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Please check the leave request details.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    try {
      const data = parsed.data;

      const employee = await prisma.employee.findUnique({
        where: { id: data.employeeId },
        select: { id: true },
      });

      if (!employee) {
        res.status(404).json({
          success: false,
          message: "Employee not found.",
        });
        return;
      }

      const request = await prisma.leaveRequest.create({
        data: {
          employeeId: data.employeeId,
          leaveType: data.leaveType,
          startDate: parseAttendanceDate(data.startDate),
          endDate: parseAttendanceDate(data.endDate),
          reason: data.reason || null,
        },
        include: {
          employee: {
            select: {
              id: true,
              employeeNo: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      });

      await managementAudit(
        "STAFF_LEAVE_REQUESTED",
        req,
        "LEAVE_REQUEST",
        request.id,
      );

      res.status(201).json({
        success: true,
        message: "Leave request submitted successfully.",
        data: request,
      });
    } catch (error) {
      console.error("Leave request creation failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to submit leave request.",
      });
    }
  },
);

// Approve or reject a pending leave request
app.patch(
  "/api/staff/leave-requests/:id/review",
  authenticate,
  requirePermission("staff.manage"),
  async (req, res) => {
    const parsed = leaveReviewSchema.safeParse(req.body);
    const requestId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (!parsed.success || !requestId) {
      res.status(400).json({
        success: false,
        message: "Provide a valid leave review decision.",
        errors: parsed.success ? undefined : parsed.error.flatten(),
      });
      return;
    }

    try {
      const result = await prisma.$transaction(async (tx) => {
        const existing = await tx.leaveRequest.findUnique({
          where: { id: requestId },
          select: { id: true, status: true },
        });

        if (!existing) {
          return { type: "NOT_FOUND" as const };
        }

        if (existing.status !== "PENDING") {
          return { type: "ALREADY_REVIEWED" as const };
        }

        const updated = await tx.leaveRequest.update({
          where: {
            id: requestId,
            status: "PENDING",
          },
          data: {
            status: parsed.data.status,
            reviewedById: (req as AuthRequest).auth!.userId,
          },
          include: {
            employee: {
              select: {
                id: true,
                employeeNo: true,
                firstName: true,
                lastName: true,
              },
            },
            reviewedBy: {
              select: {
                id: true,
                username: true,
              },
            },
          },
        });

        return { type: "UPDATED" as const, data: updated };
      });

      if (result.type === "NOT_FOUND") {
        res.status(404).json({
          success: false,
          message: "Leave request not found.",
        });
        return;
      }

      if (result.type === "ALREADY_REVIEWED") {
        res.status(409).json({
          success: false,
          message: "This leave request has already been reviewed.",
        });
        return;
      }

      await managementAudit(
        `STAFF_LEAVE_${parsed.data.status}`,
        req,
        "LEAVE_REQUEST",
        result.data.id,
      );

      res.json({
        success: true,
        message: `Leave request ${parsed.data.status.toLowerCase()} successfully.`,
        data: result.data,
      });
    } catch (error) {
      console.error("Leave request review failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to review leave request.",
      });
    }
  },
);

// Allow users with either billing management or payment management access.
function requireBillingAccess(req: Request, res: Response, next: NextFunction) {
  const auth = (req as AuthRequest).auth;

  if (
    !auth?.permissions.includes("billing.manage") &&
    !auth?.permissions.includes("payments.manage")
  ) {
    res.status(403).json({
      success: false,
      message: "You do not have permission to perform this action.",
    });
    return;
  }

  next();
}

// List invoices
app.get(
  "/api/billing/invoices",
  authenticate,
  requireBillingAccess,
  async (req, res) => {
    try {
      const search =
        typeof req.query.search === "string" ? req.query.search.trim() : "";

      const invoices = await prisma.invoice.findMany({
        where: {
          ...(search
            ? {
              OR: [
                { invoiceNo: { contains: search, mode: "insensitive" as const } },
                {
                  patient: {
                    OR: [
                      { firstName: { contains: search, mode: "insensitive" as const } },
                      { lastName: { contains: search, mode: "insensitive" as const } },
                    ],
                  },
                },
              ],
            }
            : {}),
        },
        include: {
          patient: {
            select: {
              id: true,
              patientNo: true,
              firstName: true,
              lastName: true,
            },
          },
          items: true,
          payments: true,
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      });

      res.json({ success: true, data: invoices });
    } catch (error) {
      console.error("Invoice listing failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve invoices.",
      });
    }
  },
);

// Invoice details
app.get(
  "/api/billing/invoices/:id",
  authenticate,
  requireBillingAccess,
  async (req, res) => {
    try {


      const invoiceId = Array.isArray(req.params.id)
        ? req.params.id[0]
        : req.params.id;

      const invoice = await prisma.invoice.findUnique({
        where: { id: invoiceId },
        include: {
          patient: true,
          admission: true,
          items: true,
          payments: {
            include: {
              receivedBy: {
                select: { id: true, username: true },
              },
            },
            orderBy: { paidAt: "desc" },
          },
        },
      });

      if (!invoice) {
        res.status(404).json({
          success: false,
          message: "Invoice not found.",
        });
        return;
      }

      res.json({ success: true, data: invoice });
    } catch (error) {
      console.error("Invoice retrieval failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve invoice.",
      });
    }
  },
);

// Create a draft invoice
app.post(
  "/api/billing/invoices",
  authenticate,
  requirePermission("billing.manage"),
  async (req, res) => {
    const parsed = createInvoiceSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Invalid invoice information.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    try {
      const data = parsed.data;

      const patient = await prisma.patient.findUnique({
        where: { id: data.patientId },
        select: { id: true },
      });

      if (!patient) {
        res.status(404).json({
          success: false,
          message: "Patient not found.",
        });
        return;
      }

      if (data.admissionId) {
        const admission = await prisma.admission.findFirst({
          where: {
            id: data.admissionId,
            patientId: data.patientId,
          },
          select: { id: true },
        });

        if (!admission) {
          res.status(400).json({
            success: false,
            message: "The admission does not belong to this patient.",
          });
          return;
        }
      }

      const subtotalCents = data.items.reduce(
        (total, item) =>
          total + moneyToCents(item.unitPrice) * item.quantity,
        0,
      );
      const discountCents = moneyToCents(data.discount);
      const taxCents = moneyToCents(data.tax);

      if (
        discountCents > subtotalCents ||
        subtotalCents - discountCents + taxCents <= 0
      ) {
        res.status(400).json({
          success: false,
          message: "Invalid discount, tax, or invoice total.",
        });
        return;
      }

      const totalCents = subtotalCents - discountCents + taxCents;

      const invoice = await prisma.invoice.create({
        data: {
          invoiceNo: createDocumentNumber("INV"),
          patientId: data.patientId,
          admissionId: data.admissionId || null,
          subtotal: centsToMoney(subtotalCents),
          discount: centsToMoney(discountCents),
          tax: centsToMoney(taxCents),
          total: centsToMoney(totalCents),
          dueAt: data.dueAt ? new Date(data.dueAt) : null,
          status: "DRAFT",
          items: {
            create: data.items.map((item) => {
              const amountCents =
                moneyToCents(item.unitPrice) * item.quantity;

              return {
                description: item.description,
                category: item.category,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                amount: centsToMoney(amountCents),
              };
            }),
          },
        },
        include: {
          patient: true,
          items: true,
        },
      });

      await managementAudit(
        "INVOICE_CREATED",
        req,
        "INVOICE",
        invoice.id,
      );

      res.status(201).json({
        success: true,
        message: "Draft invoice created successfully.",
        data: invoice,
      });
    } catch (error) {
      console.error("Invoice creation failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to create invoice.",
      });
    }
  },
);

// Issue a draft invoice
app.patch(
  "/api/billing/invoices/:id/issue",
  authenticate,
  requirePermission("billing.manage"),
  async (req, res) => {
    try {

      const invoiceId = Array.isArray(req.params.id)
        ? req.params.id[0]
        : req.params.id;

      const result = await prisma.invoice.updateMany({
        where: {
          id: invoiceId,
          status: "DRAFT",
        },
        data: {
          status: "ISSUED",
          issuedAt: new Date(),
        },
      });

      if (result.count === 0) {
        const existing = await prisma.invoice.findUnique({
          where: { id: invoiceId },
          select: { id: true },
        });

        res.status(existing ? 409 : 404).json({
          success: false,
          message: existing
            ? "Only draft invoices can be issued."
            : "Invoice not found.",
        });
        return;
      }

      const invoice = await prisma.invoice.findUnique({
        where: { id: invoiceId },
        include: { patient: true, items: true },
      });

      await managementAudit(
        "INVOICE_ISSUED",
        req,
        "INVOICE",
        invoiceId,
      );

      res.json({
        success: true,
        message: "Invoice issued successfully.",
        data: invoice,
      });
    } catch (error) {
      console.error("Invoice issue failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to issue invoice.",
      });
    }
  },
);

// Record a full or partial payment
app.post(
  "/api/billing/invoices/:id/payments",
  authenticate,
  requireBillingAccess,
  async (req, res) => {
    const parsed = createPaymentSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Invalid payment information.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    const invoiceId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    const paymentCents = moneyToCents(parsed.data.amount);



    if (paymentCents <= 0) {
      res.status(400).json({
        success: false,
        message: "Payment amount must be greater than zero.",
      });
      return;
    }

    try {

      const result = await prisma.$transaction(
        async (tx) => {
          const invoice = await tx.invoice.findUnique({
            where: { id: invoiceId },
            include: { payments: true },
          });

          if (!invoice) {
            return { type: "NOT_FOUND" as const };
          }

          if (!["ISSUED", "PARTIALLY_PAID"].includes(invoice.status)) {
            return { type: "INVALID_STATUS" as const };
          }

          const paidCents = invoice.payments.reduce(
            (total, payment) =>
              total + moneyToCents(payment.amount.toFixed(2)),
            0,
          );

          const outstandingCents =
            moneyToCents(invoice.total.toFixed(2)) - paidCents;

          if (paymentCents > outstandingCents) {
            return {
              type: "EXCEEDS_BALANCE" as const,
              outstandingCents,
            };
          }

          const payment = await tx.payment.create({
            data: {
              invoiceId,
              receivedById: (req as AuthRequest).auth!.userId,
              receiptNo: createDocumentNumber("RCT"),
              amount: centsToMoney(paymentCents),
              method: parsed.data.method,
              reference: parsed.data.reference || null,
            },
          });

          const newPaidCents = paidCents + paymentCents;
          const newStatus =
            newPaidCents >= moneyToCents(invoice.total.toFixed(2))
              ? "PAID"
              : "PARTIALLY_PAID";

          await tx.invoice.update({
            where: { id: invoiceId },
            data: { status: newStatus },
          });

          return {
            type: "SUCCESS" as const,
            payment,
            newStatus,
            outstandingCents: outstandingCents - paymentCents,
          };
        },
        { isolationLevel: "Serializable" },
      );

      if (result.type === "NOT_FOUND") {
        res.status(404).json({
          success: false,
          message: "Invoice not found.",
        });
        return;
      }

      if (result.type === "INVALID_STATUS") {
        res.status(409).json({
          success: false,
          message: "Payments can only be recorded against issued invoices.",
        });
        return;
      }

      if (result.type === "EXCEEDS_BALANCE") {
        res.status(400).json({
          success: false,
          message: "Payment exceeds the outstanding balance.",
          outstandingBalance: centsToMoney(result.outstandingCents),
        });
        return;
      }

      await managementAudit(
        "INVOICE_PAYMENT_RECORDED",
        req,
        "PAYMENT",
        result.payment.id,
      );

      res.status(201).json({
        success: true,
        message: "Payment recorded successfully.",
        data: {
          payment: result.payment,
          invoiceStatus: result.newStatus,
          outstandingBalance: centsToMoney(result.outstandingCents),
        },
      });
    } catch (error) {
      console.error("Payment recording failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to record payment.",
      });
    }
  },
);

// Payment history
app.get(
  "/api/billing/payments",
  authenticate,
  requireBillingAccess,
  async (_req, res) => {
    try {
      const payments = await prisma.payment.findMany({
        include: {
          invoice: {
            select: {
              id: true,
              invoiceNo: true,
              patient: {
                select: {
                  id: true,
                  patientNo: true,
                  firstName: true,
                  lastName: true,
                },
              },
            },
          },
          receivedBy: {
            select: { id: true, username: true },
          },
        },
        orderBy: { paidAt: "desc" },
        take: 100,
      });

      res.json({ success: true, data: payments });
    } catch (error) {
      console.error("Payment history retrieval failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve payment history.",
      });
    }
  },
);

// Receipt details
app.get(
  "/api/billing/payments/:id/receipt",
  authenticate,
  requireBillingAccess,
  async (req, res) => {
    try {
      const paymentId = Array.isArray(req.params.id)
        ? req.params.id[0]
        : req.params.id;
      const payment = await prisma.payment.findUnique({
        where: { id: paymentId },
        include: {
          invoice: {
            include: {
              patient: true,
              items: true,
            },
          },
          receivedBy: {
            select: { id: true, username: true },
          },
        },
      });

      if (!payment) {
        res.status(404).json({
          success: false,
          message: "Receipt not found.",
        });
        return;
      }

      res.json({ success: true, data: payment });
    } catch (error) {
      console.error("Receipt retrieval failed:", error);
      res.status(500).json({
        success: false,
        message: "Unable to retrieve receipt.",
      });
    }
  },
);


function getReportDateRange(req: Request) {
  const fromValue = req.query.from;
  const toValue = req.query.to;

  const from =
    typeof fromValue === "string" ? new Date(fromValue) : undefined;

  const to =
    typeof toValue === "string" ? new Date(toValue) : undefined;

  if (
    (from && Number.isNaN(from.getTime())) ||
    (to && Number.isNaN(to.getTime()))
  ) {
    return null;
  }

  if (from) from.setHours(0, 0, 0, 0);
  if (to) to.setHours(23, 59, 59, 999);

  if (from && to && from > to) return null;

  return {
    from,
    to,
    createdAt: {
      ...(from ? { gte: from } : {}),
      ...(to ? { lte: to } : {}),
    },
  };
}

// ============================================
// REPORTS: PATIENTS
// ============================================

app.get(
  "/api/reports/patients",
  authenticate,
  requirePermission("reports.read"),
  async (req, res) => {
    try {
      const range = getReportDateRange(req);

      if (!range) {
        res.status(400).json({
          success: false,
          message: "Invalid report date range.",
        });
        return;
      }

      const where = {
        ...(range.from || range.to
          ? {
            registeredAt: {
              ...(range.from ? { gte: range.from } : {}),
              ...(range.to ? { lte: range.to } : {}),
            },
          }
          : {}),
      };

      const [
        totalPatients,
        activePatients,
        inactivePatients,
        deceasedPatients,
        registrationsByStatus,
        registrationsByGender,
        recentPatients,
      ] = await Promise.all([
        prisma.patient.count(),
        prisma.patient.count({ where: { status: "ACTIVE" } }),
        prisma.patient.count({ where: { status: "INACTIVE" } }),
        prisma.patient.count({ where: { status: "DECEASED" } }),
        prisma.patient.groupBy({
          by: ["status"],
          where,
          _count: { id: true },
        }),
        prisma.patient.groupBy({
          by: ["gender"],
          where,
          _count: { id: true },
        }),
        prisma.patient.findMany({
          where,
          orderBy: { registeredAt: "desc" },
          take: 10,
          select: {
            id: true,
            patientNo: true,
            firstName: true,
            lastName: true,
            gender: true,
            status: true,
            registeredAt: true,
          },
        }),
      ]);

      res.json({
        success: true,
        data: {
          summary: {
            totalPatients,
            activePatients,
            inactivePatients,
            deceasedPatients,
          },
          registrationsByStatus,
          registrationsByGender,
          recentPatients,
        },
      });
    } catch (error) {
      console.error("Patient report error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to generate patient report.",
      });
    }
  },
);

// ============================================
// REPORTS: APPOINTMENTS
// ============================================

app.get(
  "/api/reports/appointments",
  authenticate,
  requirePermission("reports.read"),
  async (req, res) => {
    try {
      const range = getReportDateRange(req);

      if (!range) {
        res.status(400).json({
          success: false,
          message: "Invalid report date range.",
        });
        return;
      }

      const where = {
        ...(range.from || range.to
          ? {
            scheduledAt: {
              ...(range.from ? { gte: range.from } : {}),
              ...(range.to ? { lte: range.to } : {}),
            },
          }
          : {}),
      };

      const [
        totalAppointments,
        appointmentsByStatus,
        recentAppointments,
      ] = await Promise.all([
        prisma.appointment.count({ where }),
        prisma.appointment.groupBy({
          by: ["status"],
          where,
          _count: { id: true },
        }),
        prisma.appointment.findMany({
          where,
          orderBy: { scheduledAt: "desc" },
          take: 10,
          select: {
            id: true,
            scheduledAt: true,
            durationMinutes: true,
            reason: true,
            status: true,
            patient: {
              select: {
                patientNo: true,
                firstName: true,
                lastName: true,
              },
            },
          },
        }),
      ]);

      res.json({
        success: true,
        data: {
          summary: {
            totalAppointments,
          },
          appointmentsByStatus,
          recentAppointments,
        },
      });
    } catch (error) {
      console.error("Appointment report error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to generate appointment report.",
      });
    }
  },
);

// ============================================
// REPORTS: REVENUE
// ============================================

app.get(
  "/api/reports/revenue",
  authenticate,
  requireAnyPermission(["reports.read", "reports.revenue.read"]),
  async (req, res) => {
    try {
      const range = getReportDateRange(req);

      if (!range) {
        res.status(400).json({
          success: false,
          message: "Invalid report date range.",
        });
        return;
      }

      const paymentWhere = {
        paidAt: range.createdAt,
      };

      const invoiceWhere = {
        ...(range.from || range.to
          ? {
            issuedAt: {
              ...(range.from ? { gte: range.from } : {}),
              ...(range.to ? { lte: range.to } : {}),
            },
          }
          : {}),
      };

      const [
        totalRevenue,
        paymentCount,
        paymentsByMethod,
        invoicesByStatus,
        outstandingInvoices,
        recentPayments,
      ] = await Promise.all([
        prisma.payment.aggregate({
          where: paymentWhere,
          _sum: { amount: true },
        }),
        prisma.payment.count({ where: paymentWhere }),
        prisma.payment.groupBy({
          by: ["method"],
          where: paymentWhere,
          _sum: { amount: true },
          _count: { id: true },
        }),
        prisma.invoice.groupBy({
          by: ["status"],
          where: invoiceWhere,
          _count: { id: true },
          _sum: { total: true },
        }),
        prisma.invoice.findMany({
          where: {
            status: {
              in: ["ISSUED", "PARTIALLY_PAID"],
            },
          },
          select: {
            id: true,
            invoiceNo: true,
            total: true,
            status: true,
            patient: {
              select: {
                firstName: true,
                lastName: true,
                patientNo: true,
              },
            },
            payments: {
              select: {
                amount: true,
              },
            },
          },
          orderBy: { createdAt: "desc" },
          take: 10,
        }),
        prisma.payment.findMany({
          where: paymentWhere,
          orderBy: { paidAt: "desc" },
          take: 10,
          select: {
            id: true,
            receiptNo: true,
            amount: true,
            method: true,
            paidAt: true,
            invoice: {
              select: {
                invoiceNo: true,
                patient: {
                  select: {
                    firstName: true,
                    lastName: true,
                  },
                },
              },
            },
          },
        }),
      ]);

      const outstanding = outstandingInvoices.map((invoice) => {
        const paid = invoice.payments.reduce(
          (sum, payment) => sum + Number(payment.amount),
          0,
        );

        return {
          id: invoice.id,
          invoiceNo: invoice.invoiceNo,
          patient: invoice.patient,
          total: Number(invoice.total),
          paid,
          outstanding: Math.max(0, Number(invoice.total) - paid),
          status: invoice.status,
        };
      });

      res.json({
        success: true,
        data: {
          summary: {
            totalRevenue: Number(totalRevenue._sum.amount ?? 0),
            paymentCount,
            outstandingBalance: outstanding.reduce(
              (sum, invoice) => sum + invoice.outstanding,
              0,
            ),
          },
          paymentsByMethod,
          invoicesByStatus,
          outstandingInvoices: outstanding,
          recentPayments,
        },
      });
    } catch (error) {
      console.error("Revenue report error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to generate revenue report.",
      });
    }
  },
);

// ============================================
// REPORTS: PHARMACY
// ============================================

app.get(
  "/api/reports/pharmacy",
  authenticate,
  requirePermission("reports.read"),
  async (req, res) => {
    try {
      const range = getReportDateRange(req);

      if (!range) {
        res.status(400).json({
          success: false,
          message: "Invalid report date range.",
        });
        return;
      }

      const now = new Date();
      const expiryLimit = new Date(now);
      expiryLimit.setDate(expiryLimit.getDate() + 90);

      const [medicines, prescriptionsByStatus, totalPrescriptions] =
        await Promise.all([
          prisma.medicine.findMany({
            where: { isActive: true },
            orderBy: { name: "asc" },
            select: {
              id: true,
              code: true,
              name: true,
              genericName: true,
              unit: true,
              reorderLevel: true,
              batches: {
                select: {
                  batchNumber: true,
                  expiryDate: true,
                  quantityAvailable: true,
                  sellingPrice: true,
                },
              },
            },
          }),
          prisma.prescription.groupBy({
            by: ["status"],
            where: {
              issuedAt: range.createdAt,
            },
            _count: { id: true },
          }),
          prisma.prescription.count({
            where: {
              issuedAt: range.createdAt,
            },
          }),
        ]);

      const inventory = medicines.map((medicine) => {
        const validBatches = medicine.batches.filter(
          (batch) =>
            batch.expiryDate >= now && batch.quantityAvailable > 0,
        );

        const totalStock = validBatches.reduce(
          (sum, batch) => sum + batch.quantityAvailable,
          0,
        );

        const expiredStock = medicine.batches
          .filter((batch) => batch.expiryDate < now)
          .reduce((sum, batch) => sum + batch.quantityAvailable, 0);

        return {
          id: medicine.id,
          code: medicine.code,
          name: medicine.name,
          genericName: medicine.genericName,
          unit: medicine.unit,
          reorderLevel: medicine.reorderLevel,
          totalStock,
          expiredStock,
          lowStock: totalStock <= medicine.reorderLevel,
        };
      });

      const lowStockMedicines = inventory.filter(
        (medicine) => medicine.lowStock,
      );

      const expiredBatches = medicines.flatMap((medicine) =>
        medicine.batches
          .filter(
            (batch) =>
              batch.expiryDate < now && batch.quantityAvailable > 0,
          )
          .map((batch) => ({
            medicineName: medicine.name,
            batchNumber: batch.batchNumber,
            expiryDate: batch.expiryDate,
            quantityAvailable: batch.quantityAvailable,
          })),
      );

      const expiringBatches = medicines.flatMap((medicine) =>
        medicine.batches
          .filter(
            (batch) =>
              batch.expiryDate >= now &&
              batch.expiryDate <= expiryLimit &&
              batch.quantityAvailable > 0,
          )
          .map((batch) => ({
            medicineName: medicine.name,
            batchNumber: batch.batchNumber,
            expiryDate: batch.expiryDate,
            quantityAvailable: batch.quantityAvailable,
          })),
      );

      const totalStock = inventory.reduce(
        (sum, medicine) => sum + medicine.totalStock,
        0,
      );

      res.json({
        success: true,
        data: {
          summary: {
            totalMedicines: medicines.length,
            totalStock,
            lowStockCount: lowStockMedicines.length,
            expiredBatchCount: expiredBatches.length,
            expiringBatchCount: expiringBatches.length,
            totalPrescriptions,
          },
          prescriptionsByStatus,
          inventory,
          lowStockMedicines,
          expiredBatches,
          expiringBatches,
        },
      });
    } catch (error) {
      console.error("Pharmacy report error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to generate pharmacy report.",
      });
    }
  },
);

// ============================================
// REPORTS: LABORATORY
// ============================================

app.get(
  "/api/reports/laboratory",
  authenticate,
  requirePermission("reports.read"),
  async (req, res) => {
    try {
      const range = getReportDateRange(req);

      if (!range) {
        res.status(400).json({
          success: false,
          message: "Invalid report date range.",
        });
        return;
      }

      const where = {
        requestedAt: range.createdAt,
      };

      const [
        totalOrders,
        ordersByStatus,
        totalTestItems,
        testItemsByStatus,
        recentOrders,
      ] = await Promise.all([
        prisma.labOrder.count({ where }),

        prisma.labOrder.groupBy({
          by: ["status"],
          where,
          _count: { id: true },
        }),

        prisma.labOrderItem.count({
          where: {
            labOrder: where,
          },
        }),

        prisma.labOrderItem.groupBy({
          by: ["status"],
          where: {
            labOrder: where,
          },
          _count: { id: true },
        }),

        prisma.labOrder.findMany({
          where,
          orderBy: { requestedAt: "desc" },
          take: 10,
          select: {
            id: true,
            status: true,
            requestedAt: true,
            patient: {
              select: {
                patientNo: true,
                firstName: true,
                lastName: true,
              },
            },
            items: {
              select: {
                id: true,
                status: true,
                resultValue: true,
                resultUnit: true,
              },
            },
          },
        }),
      ]);

      res.json({
        success: true,
        data: {
          summary: {
            totalOrders,
            totalTestItems,
          },
          ordersByStatus,
          testItemsByStatus,
          recentOrders,
        },
      });
    } catch (error) {
      console.error("Laboratory report error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to generate laboratory report.",
      });
    }
  },
);

// ============================================
// REPORTS: STAFF
// ============================================

app.get(
  "/api/reports/staff",
  authenticate,
  requirePermission("reports.read"),
  async (req, res) => {
    try {
      const range = getReportDateRange(req);

      if (!range) {
        res.status(400).json({
          success: false,
          message: "Invalid report date range.",
        });
        return;
      }

      const attendanceWhere = {
        ...(range.from || range.to
          ? {
            date: {
              ...(range.from ? { gte: range.from } : {}),
              ...(range.to ? { lte: range.to } : {}),
            },
          }
          : {}),
      };

      const leaveWhere = {
        createdAt: range.createdAt,
      };

      const [
        totalEmployees,
        activeEmployees,
        inactiveEmployees,
        employeesOnLeave,
        employeesByDepartment,
        attendanceByStatus,
        leaveRequestsByStatus,
        recentAttendance,
      ] = await Promise.all([
        prisma.employee.count(),

        prisma.employee.count({
          where: { status: "ACTIVE" },
        }),

        prisma.employee.count({
          where: { status: "INACTIVE" },
        }),

        prisma.employee.count({
          where: { status: "ON_LEAVE" },
        }),

        prisma.employee.groupBy({
          by: ["departmentId"],
          _count: { id: true },
        }),

        prisma.employeeAttendance.groupBy({
          by: ["status"],
          where: attendanceWhere,
          _count: { id: true },
        }),

        prisma.leaveRequest.groupBy({
          by: ["status"],
          where: leaveWhere,
          _count: { id: true },
        }),

        prisma.employeeAttendance.findMany({
          where: attendanceWhere,
          orderBy: { date: "desc" },
          take: 10,
          select: {
            id: true,
            date: true,
            checkIn: true,
            checkOut: true,
            status: true,
            employee: {
              select: {
                employeeNo: true,
                firstName: true,
                lastName: true,
                jobTitle: true,
              },
            },
          },
        }),
      ]);

      const departments = await prisma.department.findMany({
        select: {
          id: true,
          name: true,
        },
      });

      const departmentMap = new Map(
        departments.map((department) => [
          department.id,
          department.name,
        ]),
      );

      const departmentDistribution = employeesByDepartment.map(
        (item) => ({
          departmentId: item.departmentId,
          departmentName: item.departmentId
            ? departmentMap.get(item.departmentId) ?? "Unknown Department"
            : "Unassigned",
          employeeCount: item._count.id,
        }),
      );

      res.json({
        success: true,
        data: {
          summary: {
            totalEmployees,
            activeEmployees,
            inactiveEmployees,
            employeesOnLeave,
          },
          departmentDistribution,
          attendanceByStatus,
          leaveRequestsByStatus,
          recentAttendance,
        },
      });
    } catch (error) {
      console.error("Staff report error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to generate staff report.",
      });
    }
  },
);

app.use((_error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  res.status(500).json({
    success: false,
    message: "An unexpected server error occurred.",
  });
});

const server = app.listen(PORT, () => {
  console.log(`H-Bee HMS API running at http://localhost:${PORT}`);
});

async function shutdown() {
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
