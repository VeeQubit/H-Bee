
import { useCallback, useEffect, useState } from "react";
import axios from "axios";
import {
    Users,
    CalendarDays,
    BedDouble,
    Stethoscope,
    RefreshCw,
    Activity,
    Clock,
} from "lucide-react";

interface DashboardPageProps {
    token: string;
    permissions: string[];
}

interface DashboardData {
    summary: {
        totalPatients: number | null;
        activePatients: number | null;
        todayAppointments: number | null;
        activeAdmissions: number | null;
        totalDoctors: number | null;
    };
    appointmentsByStatus: {
        status: string;
        _count: { _all: number };
    }[] | null;
    recentPatients: {
        id: string;
        patientNo: string;
        firstName: string;
        lastName: string;
        gender: string;
        registeredAt: string;
        status: string;
    }[] | null;
    upcomingAppointments: {
        id: string;
        scheduledAt: string;
        status: string;
        patient: {
            patientNo: string;
            firstName: string;
            lastName: string;
        };
        doctor: {
            employee: {
                firstName: string;
                lastName: string;
            };
        };
        department: { name: string };
    }[] | null;
    currentAdmissions: {
        id: string;
        admissionNo: string;
        bedNumber: string | null;
        admittedAt: string;
        patient: {
            patientNo: string;
            firstName: string;
            lastName: string;
        };
        department: { name: string };
    }[] | null;
    access: {
        patients: boolean;
        appointments: boolean;
        admissions: boolean;
        doctors: boolean;
    };
}

const api = axios.create({
    baseURL: import.meta.env.VITE_API_URL,
});

function formatDate(value: string) {
    return new Date(value).toLocaleDateString();
}

function formatTime(value: string) {
    return new Date(value).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
    });
}

function DashboardPage({ token }: DashboardPageProps) {
    const [data, setData] = useState<DashboardData | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const loadDashboard = useCallback(async () => {
        try {
            setLoading(true);
            setError("");

            const response = await api.get("/dashboard/overview", {
                headers: { Authorization: `Bearer ${token}` },
            });

            setData(response.data.data);
        } catch (err) {
            console.error("Dashboard loading failed:", err);
            setError(
                axios.isAxiosError(err)
                    ? err.response?.data?.message || "Unable to load dashboard."
                    : "Unable to load dashboard.",
            );
        } finally {
            setLoading(false);
        }
    }, [token]);

    useEffect(() => {
        void loadDashboard();
    }, [loadDashboard]);

    if (loading && !data) {
        return <div className="dashboard-loading">Loading hospital overview...</div>;
    }

    if (error && !data) {
        return (
            <div className="dashboard-error">
                <p>{error}</p>
                <button onClick={() => void loadDashboard()}>
                    <RefreshCw size={16} /> Try again
                </button>
            </div>
        );
    }

    if (!data) return null;

    const cards = [
        {
            label: "Total Patients",
            value: data.summary.totalPatients,
            icon: Users,
            color: "blue",
        },
        {
            label: "Today's Appointments",
            value: data.summary.todayAppointments,
            icon: CalendarDays,
            color: "lavender",
        },
        {
            label: "Active Admissions",
            value: data.summary.activeAdmissions,
            icon: BedDouble,
            color: "peach",
        },
        {
            label: "Total Doctors",
            value: data.summary.totalDoctors,
            icon: Stethoscope,
            color: "mint",
        },
    ];

    return (
        <div className="hospital-dashboard">
            <div className="dashboard-welcome">
                <button
                    className="dashboard-refresh"
                    onClick={() => void loadDashboard()}
                    disabled={loading}
                >
                    <RefreshCw size={16} />
                    Refresh
                </button>
            </div>

            <div className="dashboard-stat-grid">
                {cards.map((card) => {
                    const Icon = card.icon;

                    return (
                        <div className="dashboard-stat-card" key={card.label}>
                            <div className={`dashboard-stat-icon ${card.color}`}>
                                <Icon size={21} />
                            </div>
                            <div>
                                <span>{card.label}</span>
                                <strong>
                                    {card.value === null ? "—" : card.value.toLocaleString()}
                                </strong>
                            </div>
                        </div>
                    );
                })}
            </div>

            {data.access.patients && (
                <section className="dashboard-panel">
                    <div className="dashboard-panel-heading">
                        <div>
                            <h3>Recent Patient Registrations</h3>
                            <p>Latest patients registered in the hospital</p>
                        </div>
                        <Users size={20} />
                    </div>

                    {data.recentPatients?.length ? (
                        <div className="dashboard-table-wrap">
                            <table className="dashboard-table">
                                <thead>
                                    <tr>
                                        <th>Patient No.</th>
                                        <th>Patient Name</th>
                                        <th>Gender</th>
                                        <th>Registered</th>
                                        <th>Status</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.recentPatients.map((patient) => (
                                        <tr key={patient.id}>
                                            <td>{patient.patientNo}</td>
                                            <td>{patient.firstName} {patient.lastName}</td>
                                            <td>{patient.gender}</td>
                                            <td>{formatDate(patient.registeredAt)}</td>
                                            <td>
                                                <span className="dashboard-status">
                                                    {patient.status}
                                                </span>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <p className="dashboard-empty">No patient registrations found.</p>
                    )}
                </section>
            )}

            {data.access.appointments && (
                <section className="dashboard-panel">
                    <div className="dashboard-panel-heading">
                        <div>
                            <h3>Upcoming Appointments</h3>
                            <p>Today's scheduled and ongoing appointments</p>
                        </div>
                        <CalendarDays size={20} />
                    </div>

                    {data.upcomingAppointments?.length ? (
                        <div className="dashboard-activity-list">
                            {data.upcomingAppointments.map((appointment) => (
                                <div className="dashboard-activity-row" key={appointment.id}>
                                    <div className="dashboard-activity-icon">
                                        <Clock size={18} />
                                    </div>
                                    <div className="dashboard-activity-copy">
                                        <strong>
                                            {appointment.patient.firstName} {appointment.patient.lastName}
                                        </strong>
                                        <span>
                                            Dr. {appointment.doctor.employee.firstName}{" "}
                                            {appointment.doctor.employee.lastName}
                                            {" · "}
                                            {appointment.department.name}
                                        </span>
                                    </div>
                                    <div className="dashboard-activity-meta">
                                        <strong>{formatTime(appointment.scheduledAt)}</strong>
                                        <span>{appointment.status.replaceAll("_", " ")}</span>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <p className="dashboard-empty">No upcoming appointments found.</p>
                    )}
                </section>
            )}

            {data.access.admissions && (
                <section className="dashboard-panel">
                    <div className="dashboard-panel-heading">
                        <div>
                            <h3>Current Admissions</h3>
                            <p>Patients currently admitted to the hospital</p>
                        </div>
                        <BedDouble size={20} />
                    </div>

                    {data.currentAdmissions?.length ? (
                        <div className="dashboard-table-wrap">
                            <table className="dashboard-table">
                                <thead>
                                    <tr>
                                        <th>Admission No.</th>
                                        <th>Patient</th>
                                        <th>Department</th>
                                        <th>Bed</th>
                                        <th>Admitted</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.currentAdmissions.map((admission) => (
                                        <tr key={admission.id}>
                                            <td>{admission.admissionNo}</td>
                                            <td>{admission.patient.firstName} {admission.patient.lastName}</td>
                                            <td>{admission.department.name}</td>
                                            <td>{admission.bedNumber || "—"}</td>
                                            <td>{formatDate(admission.admittedAt)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <p className="dashboard-empty">No active admissions found.</p>
                    )}
                </section>
            )}

            {data.access.appointments && (
                <section className="dashboard-panel">
                    <div className="dashboard-panel-heading">
                        <div>
                            <h3>Today's Appointment Status</h3>
                            <p>Appointment distribution by current status</p>
                        </div>
                        <Activity size={20} />
                    </div>

                    <div className="dashboard-status-grid">
                        {data.appointmentsByStatus?.length ? (
                            data.appointmentsByStatus.map((item) => (
                                <div className="dashboard-status-card" key={item.status}>
                                    <span>{item.status.replaceAll("_", " ")}</span>
                                    <strong>{item._count._all}</strong>
                                </div>
                            ))
                        ) : (
                            <p className="dashboard-empty">No appointments recorded today.</p>
                        )}
                    </div>
                </section>
            )}
        </div>
    );
}

export default DashboardPage;
