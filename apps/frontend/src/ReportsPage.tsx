
import { useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";
import {
    Bar,
    BarChart,
    CartesianGrid,
    Cell,
    Legend,
    Pie,
    PieChart,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import {
    Activity,
    BarChart3,
    CalendarDays,
    Download,
    FlaskConical,
    Pill,
    RefreshCw,
    Users,
    Wallet,
} from "lucide-react";

const api = axios.create({
    baseURL: import.meta.env.VITE_API_URL,
});

type ReportKey =
    | "patients"
    | "appointments"
    | "revenue"
    | "pharmacy"
    | "laboratory"
    | "staff";

type DataRow = Record<string, unknown>;
type ReportData = Record<string, unknown>;

type ReportsPageProps = {
    token: string;
    permissions: string[];
};

const reportTabs: {
    key: ReportKey;
    label: string;
    icon: typeof Users;
    permission: string;
}[] = [
        { key: "patients", label: "Patients", icon: Users, permission: "reports.read" },
        { key: "appointments", label: "Appointments", icon: CalendarDays, permission: "reports.read" },
        { key: "revenue", label: "Revenue", icon: Wallet, permission: "reports.revenue.read" },
        { key: "pharmacy", label: "Pharmacy", icon: Pill, permission: "reports.read" },
        { key: "laboratory", label: "Laboratory", icon: FlaskConical, permission: "reports.read" },
        { key: "staff", label: "Staff", icon: Activity, permission: "reports.read" },
    ];

const chartColors = [
    "#57BA98",
    "#7C83DB",
    "#F4A261",
    "#5B9BD5",
    "#E88DAD",
    "#8D9B6A",
];

const chartConfig: Record<
    ReportKey,
    { title: string; key: string; type: "bar" | "pie" }[]
> = {
    patients: [
        { title: "Patient Registrations by Status", key: "registrationsByStatus", type: "pie" },
        { title: "Patient Registrations by Gender", key: "registrationsByGender", type: "bar" },
    ],
    appointments: [
        { title: "Appointments by Status", key: "appointmentsByStatus", type: "pie" },
    ],
    revenue: [
        { title: "Payments by Method", key: "paymentsByMethod", type: "pie" },
        { title: "Invoices by Status", key: "invoicesByStatus", type: "bar" },
    ],
    pharmacy: [
        { title: "Prescriptions by Status", key: "prescriptionsByStatus", type: "pie" },
    ],
    laboratory: [
        { title: "Laboratory Orders by Status", key: "ordersByStatus", type: "pie" },
        { title: "Laboratory Items by Status", key: "itemsByStatus", type: "bar" },
    ],
    staff: [
        { title: "Employees by Department", key: "employeesByDepartment", type: "bar" },
        { title: "Attendance by Status", key: "attendanceByStatus", type: "pie" },
        { title: "Leave Requests by Status", key: "leaveRequestsByStatus", type: "bar" },
    ],
};

function humanize(value: string): string {
    return value
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/_/g, " ")
        .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatValue(value: unknown): string {
    if (value === null || value === undefined) return "—";

    if (typeof value === "number") {
        return value.toLocaleString();
    }

    if (typeof value === "string") {
        return value.replace(/_/g, " ");
    }

    if (typeof value === "boolean") {
        return value ? "Yes" : "No";
    }

    return String(value);
}

function getCount(row: DataRow): number {
    const count = row._count;

    if (typeof count === "number") return count;

    if (count && typeof count === "object") {
        const countObject = count as DataRow;
        const value = countObject._all ?? countObject.id;

        if (typeof value === "number") return value;
    }

    if (typeof row.count === "number") return row.count;
    if (typeof row.total === "number") return row.total;

    return 0;
}

function getChartRows(value: unknown): DataRow[] {
    if (!Array.isArray(value)) return [];

    return value.map((item) => {
        const row = item as DataRow;
        const label =
            row.status ??
            row.gender ??
            row.method ??
            row.departmentName ??
            row.department ??
            row.name ??
            row.label ??
            "Other";

        const numericValue =
            typeof row.count === "number"
                ? row.count
                : typeof row.total === "number"
                    ? row.total
                    : typeof row.value === "number"
                        ? row.value
                        : getCount(row);

        return {
            name: String(label),
            value: numericValue,
        };
    });
}

function getTableRows(value: unknown): DataRow[] {
    if (!Array.isArray(value)) return [];

    return value.map((item) => {
        if (item && typeof item === "object") return item as DataRow;
        return { value: item };
    });
}

function formatTableCell(value: unknown): string {
    if (value === null || value === undefined) return "—";

    if (Array.isArray(value)) return `${value.length} records`;

    if (typeof value === "object") {
        const object = value as DataRow;

        if ("firstName" in object || "lastName" in object) {
            return [object.firstName, object.lastName]
                .filter(Boolean)
                .join(" ");
        }

        if ("name" in object) return formatValue(object.name);
        if ("patientNo" in object) return formatValue(object.patientNo);

        return Object.entries(object)
            .map(([key, item]) => `${humanize(key)}: ${formatValue(item)}`)
            .join(" | ");
    }

    if (typeof value === "string" && value.includes("T")) {
        const date = new Date(value);
        if (!Number.isNaN(date.getTime())) return date.toLocaleString();
    }

    return formatValue(value);
}

function SummaryCard({
    label,
    value,
    index,
}: {
    label: string;
    value: unknown;
    index: number;
}) {
    return (
        <article className="reports-summary-card">
            <span className="reports-summary-icon">
                {index === 0 ? <Users size={19} /> : <BarChart3 size={19} />}
            </span>
            <div>
                <p>{humanize(label)}</p>
                <strong>{formatValue(value)}</strong>
            </div>
        </article>
    );
}

function ReportChart({
    title,
    rows,
    type,
}: {
    title: string;
    rows: DataRow[];
    type: "bar" | "pie";
}) {
    if (rows.length === 0) {
        return (
            <section className="reports-chart-card">
                <h3>{title}</h3>
                <div className="reports-empty-chart">No chart data available.</div>
            </section>
        );
    }

    return (
        <section className="reports-chart-card">
            <h3>{title}</h3>

            <div className="reports-chart">
                <ResponsiveContainer width="100%" height="100%">
                    {type === "pie" ? (
                        <PieChart>
                            <Pie
                                data={rows}
                                dataKey="value"
                                nameKey="name"
                                cx="50%"
                                cy="48%"
                                outerRadius={105}
                                paddingAngle={3}
                                label={({ name, percent }) =>
                                    `${name} (${((percent ?? 0) * 100).toFixed(0)}%)`
                                }
                            >
                                {rows.map((_, index) => (
                                    <Cell
                                        key={`cell-${index}`}
                                        fill={chartColors[index % chartColors.length]}
                                    />
                                ))}
                            </Pie>
                            <Tooltip />
                            <Legend />
                        </PieChart>
                    ) : (
                        <BarChart
                            data={rows}
                            margin={{ top: 12, right: 12, left: 0, bottom: 8 }}
                        >
                            <CartesianGrid strokeDasharray="3 3" vertical={false} />
                            <XAxis
                                dataKey="name"
                                tick={{ fontSize: 11 }}
                                interval={0}
                            />
                            <YAxis allowDecimals={false} />
                            <Tooltip />
                            <Bar
                                dataKey="value"
                                name="Count"
                                radius={[7, 7, 0, 0]}
                            >
                                {rows.map((_, index) => (
                                    <Cell
                                        key={`bar-${index}`}
                                        fill={chartColors[index % chartColors.length]}
                                    />
                                ))}
                            </Bar>
                        </BarChart>
                    )}
                </ResponsiveContainer>
            </div>
        </section>
    );
}

export default function ReportsPage({
    token,
    permissions,
}: ReportsPageProps) {

    const visibleTabs = useMemo(
        () =>
            reportTabs.filter((tab) =>
                tab.key === "revenue"
                    ? permissions.includes("reports.read") ||
                    permissions.includes("reports.revenue.read")
                    : permissions.includes("reports.read"),
            ),
        [permissions],
    );


    const [activeReport, setActiveReport] = useState<ReportKey>(
        visibleTabs[0]?.key ?? "patients",
    );
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [reportData, setReportData] = useState<ReportData | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [reloadKey, setReloadKey] = useState(0);

    useEffect(() => {
        if (
            visibleTabs.length > 0 &&
            !visibleTabs.some((tab) => tab.key === activeReport)
        ) {
            setActiveReport(visibleTabs[0].key);
        }
    }, [activeReport, visibleTabs]);

    const loadReport = useCallback(async () => {
        setLoading(true);
        setError("");

        try {
            const response = await api.get(`/reports/${activeReport}`, {
                headers: { Authorization: `Bearer ${token}` },
                params: {
                    ...(from ? { from } : {}),
                    ...(to ? { to } : {}),
                },
            });

            setReportData(response.data.data ?? response.data);
        } catch (err) {
            console.error("Failed to load report:", err);
            setReportData(null);
            setError(
                axios.isAxiosError(err)
                    ? err.response?.data?.message ?? "Unable to load this report."
                    : "An unexpected error occurred while loading the report.",
            );
        } finally {
            setLoading(false);
        }
    }, [activeReport, from, to, token]);

    useEffect(() => {
        void loadReport();
    }, [loadReport, reloadKey]);

    const summary =
        reportData?.summary &&
            typeof reportData.summary === "object"
            ? (reportData.summary as DataRow)
            : {};

    const reportCharts = chartConfig[activeReport];

    const reportTables = reportData
        ? Object.entries(reportData).filter(
            ([key, value]) =>
                key !== "summary" && Array.isArray(value),
        )
        : [];

    if (visibleTabs.length === 0) {
        return (
            <main className="reports-page">
                <h2>Reports & Analytics</h2>
                <p>You do not have permission to access reports.</p>
            </main>
        );
    }

    return (
        <main className="reports-page">
            <header className="reports-header">
                <div>
                    <span className="reports-eyebrow">H-BEE HOSPITAL MANAGEMENT</span>
                    <h1>Reports & Analytics</h1>
                    <p>Monitor hospital performance and operational insights.</p>
                </div>

                <button
                    type="button"
                    className="reports-action-button"
                    onClick={() => window.print()}
                >
                    <Download size={17} />
                    Print Report
                </button>
            </header>

            <nav className="reports-tabs" aria-label="Report categories">
                {visibleTabs.map((tab) => {
                    const Icon = tab.icon;

                    return (
                        <button
                            type="button"
                            key={tab.key}
                            className={activeReport === tab.key ? "active" : ""}
                            onClick={() => setActiveReport(tab.key)}
                        >
                            <Icon size={17} />
                            {tab.label}
                        </button>
                    );
                })}
            </nav>

            <section className="reports-filter">
                <div className="reports-filter-title">
                    <CalendarDays size={18} />
                    <strong>Report period</strong>
                </div>

                <label>
                    From
                    <input
                        type="date"
                        value={from}
                        max={to || undefined}
                        onChange={(event) => setFrom(event.target.value)}
                    />
                </label>

                <label>
                    To
                    <input
                        type="date"
                        value={to}
                        min={from || undefined}
                        onChange={(event) => setTo(event.target.value)}
                    />
                </label>

                <button
                    type="button"
                    className="reports-clear-button"
                    onClick={() => {
                        setFrom("");
                        setTo("");
                    }}
                >
                    Clear dates
                </button>

                <button
                    type="button"
                    className="reports-refresh-button"
                    onClick={() => setReloadKey((current) => current + 1)}
                    disabled={loading}
                >
                    <RefreshCw size={16} />
                    Refresh
                </button>
            </section>

            {loading && (
                <div className="reports-state">
                    <RefreshCw className="reports-spinner" size={22} />
                    Loading {activeReport} report...
                </div>
            )}

            {!loading && error && (
                <div className="reports-error">
                    <strong>Report unavailable</strong>
                    <p>{error}</p>
                    <button type="button" onClick={() => setReloadKey((key) => key + 1)}>
                        Try again
                    </button>
                </div>
            )}

            {!loading && !error && reportData && (
                <div id="reports-print-area">
                    <div className="reports-section-heading">
                        <div>
                            <span className="reports-eyebrow">ANALYTICS OVERVIEW</span>
                            <h2>{reportTabs.find((tab) => tab.key === activeReport)?.label} Report</h2>
                        </div>
                        <span className="reports-record-label">
                            {from || to
                                ? `${from || "Beginning"} — ${to || "Today"}`
                                : "All available dates"}
                        </span>
                    </div>

                    <section className="reports-summary-grid">
                        {Object.entries(summary).map(([key, value], index) => (
                            <SummaryCard
                                key={key}
                                label={key}
                                value={value}
                                index={index}
                            />
                        ))}
                    </section>

                    <section className="reports-charts-grid">
                        {reportCharts.map((chart) => (
                            <ReportChart
                                key={chart.key}
                                title={chart.title}
                                rows={getChartRows(reportData[chart.key])}
                                type={chart.type}
                            />
                        ))}
                    </section>

                    <section className="reports-tables">
                        {reportTables.map(([key, value]) => {
                            const rows = getTableRows(value);

                            if (rows.length === 0) return null;

                            const columns = Array.from(
                                new Set(rows.flatMap((row) => Object.keys(row))),
                            );

                            return (
                                <article className="reports-table-card" key={key}>
                                    <div className="reports-table-heading">
                                        <h3>{humanize(key)}</h3>
                                        <span>{rows.length} records</span>
                                    </div>

                                    <div className="reports-table-scroll">
                                        <table>
                                            <thead>
                                                <tr>
                                                    {columns.map((column) => (
                                                        <th key={column}>{humanize(column)}</th>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {rows.map((row, index) => (
                                                    <tr key={String(row.id ?? index)}>
                                                        {columns.map((column) => (
                                                            <td key={column}>
                                                                {formatTableCell(row[column])}
                                                            </td>
                                                        ))}
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </article>
                            );
                        })}
                    </section>
                </div>
            )}

            {!loading && !error && !reportData && (
                <div className="reports-state">
                    No report data is available.
                </div>
            )}

            <footer className="reports-footer">
                <BarChart3 size={16} />
                H-Bee Hospital Management System
            </footer>
        </main>
    );
}
