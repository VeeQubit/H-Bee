import { useCallback, useEffect, useState } from "react";
import axios from "axios";
import {
    CalendarDays, Plus, RefreshCw, Search, Pencil, X,
    
} from "lucide-react";

const api = axios.create({ baseURL: import.meta.env.VITE_API_URL });

type Patient = {
    id: string;
    patientNo: string;
    firstName: string;
    lastName: string;
    phone: string | null;
    status: string;
};

type Department = {
    id: string;
    code: string;
    name: string;
};

type Doctor = {
    id: string;
    licenseNumber: string;
    specialization: string | null;
    departmentId: string | null;
    department: Department | null;
    employee: {
        firstName: string;
        lastName: string;
        status: string;
    };
};

type Appointment = {
    id: string;
    scheduledAt: string;
    durationMinutes: number;
    reason: string | null;
    notes: string | null;
    status: string;
    patient: Patient;
    doctor: Doctor;
    department: Department;
};

type AppointmentForm = {
    patientId: string;
    doctorId: string;
    departmentId: string;
    scheduledAt: string;
    durationMinutes: number;
    reason: string;
    notes: string;
};

const emptyForm: AppointmentForm = {
    patientId: "",
    doctorId: "",
    departmentId: "",
    scheduledAt: "",
    durationMinutes: 30,
    reason: "",
    notes: "",
};

const statusLabels: Record<string, string> = {
    SCHEDULED: "Scheduled",
    CHECKED_IN: "Checked in",
    IN_PROGRESS: "In progress",
    COMPLETED: "Completed",
    CANCELLED: "Cancelled",
    NO_SHOW: "No show",
};

function localDateTime(value: string) {
    const date = new Date(value);
    const offset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export default function AppointmentsPage({
    token,
    permissions,
}: {
    token: string;
    permissions: string[];
}) {
    const [appointments, setAppointments] = useState<Appointment[]>([]);
    const [patients, setPatients] = useState<Patient[]>([]);
    const [doctors, setDoctors] = useState<Doctor[]>([]);
    const [departments, setDepartments] = useState<Department[]>([]);

    const [search, setSearch] = useState("");
    const [status, setStatus] = useState("ALL");
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    const [modalOpen, setModalOpen] = useState(false);
    const [editing, setEditing] = useState<Appointment | null>(null);
    const [form, setForm] = useState<AppointmentForm>(emptyForm);

    const canManage = permissions.includes("appointments.manage");
    const canUpdate = canManage || permissions.includes("appointments.update");

    const headers = { Authorization: `Bearer ${token}` };

    const loadData = useCallback(async () => {
        setLoading(true);
        setError("");

        try {
            const [appointmentResponse, patientResponse, doctorResponse, departmentResponse] =
                await Promise.all([
                    api.get("/appointments", {
                        params: {
                            search: search.trim() || undefined,
                            status: status === "ALL" ? undefined : status,
                        },
                        headers,
                    }),
                    api.get("/patients", {
                        params: { page: 1, pageSize: 200, status: "ACTIVE" },
                        headers,
                    }),
                    api.get("/doctors", { headers }),
                    api.get("/departments", { headers }),
                ]);

            const appointmentData = appointmentResponse.data.data;
            const patientData = patientResponse.data.data;
            setAppointments(Array.isArray(appointmentData) ? appointmentData : appointmentData?.appointments ?? []);
            setPatients(patientData?.patients ?? []);
            setDoctors(doctorResponse.data.data ?? []);
            setDepartments(departmentResponse.data.data ?? []);
        } catch (err: any) {
            setError(
                err.response?.data?.message ||
                "Unable to load appointment information. Check your access permissions.",
            );
        } finally {
            setLoading(false);
        }
    }, [token, search, status]);

    useEffect(() => {
        void loadData();
    }, [loadData]);

    const openCreate = () => {
        setEditing(null);
        setForm({
            ...emptyForm,
            scheduledAt: localDateTime(new Date(Date.now() + 60 * 60 * 1000).toISOString()),
        });
        setError("");
        setNotice("");
        setModalOpen(true);
    };

    const openEdit = (appointment: Appointment) => {
        setEditing(appointment);
        setForm({
            patientId: appointment.patient.id,
            doctorId: appointment.doctor.id,
            departmentId: appointment.department.id,
            scheduledAt: localDateTime(appointment.scheduledAt),
            durationMinutes: appointment.durationMinutes,
            reason: appointment.reason ?? "",
            notes: appointment.notes ?? "",
        });
        setError("");
        setNotice("");
        setModalOpen(true);
    };

    const saveAppointment = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setSaving(true);
        setError("");
        setNotice("");

        try {
            const payload = {
                ...form,
                scheduledAt: new Date(form.scheduledAt).toISOString(),
                reason: form.reason.trim() || null,
                notes: form.notes.trim() || null,
            };

            if (editing) {
                await api.patch(`/appointments/${editing.id}`, payload, { headers });
                setNotice("Appointment updated successfully.");
            } else {
                await api.post("/appointments", payload, { headers });
                setNotice("Appointment scheduled successfully.");
            }

            setModalOpen(false);
            await loadData();
        } catch (err: any) {
            setError(
                err.response?.data?.message || "Unable to save the appointment.",
            );
        } finally {
            setSaving(false);
        }
    };

    const updateStatus = async (appointment: Appointment, nextStatus: string) => {
        if (!window.confirm(`Change this appointment to ${statusLabels[nextStatus]}?`)) {
            return;
        }

        setError("");
        setNotice("");

        try {
            await api.patch(
                `/appointments/${appointment.id}/status`,
                { status: nextStatus },
                { headers },
            );
            setNotice(`Appointment marked as ${statusLabels[nextStatus]}.`);
            await loadData();
        } catch (err: any) {
            setError(
                err.response?.data?.message || "Unable to update appointment status.",
            );
        }
    };

    const availableDoctors = doctors.filter(
        (doctor) =>
            doctor.departmentId === form.departmentId &&
            doctor.employee.status === "ACTIVE",
    );

    const nextStatuses: Record<string, string[]> = {
        SCHEDULED: ["CHECKED_IN", "CANCELLED", "NO_SHOW"],
        CHECKED_IN: ["IN_PROGRESS", "CANCELLED"],
        IN_PROGRESS: ["COMPLETED"],
    };

    return (
        <section className="appointments-workspace">
            <div className="appointments-toolbar">
                <div>
                    <p className="page-kicker">PATIENT SERVICES</p>
                    <h2>Appointment scheduling</h2>
                    <p>Schedule and manage patient appointments with hospital doctors.</p>
                </div>

                {canManage && (
                    <button className="appointment-primary-button" onClick={openCreate}>
                        <Plus size={17} /> Schedule appointment
                    </button>
                )}
            </div>

            <div className="appointments-summary">
                <div>
                    <span>Total displayed</span>
                    <strong>{appointments.length}</strong>
                </div>
                <div>
                    <span>Scheduled</span>
                    <strong>{appointments.filter((item) => item.status === "SCHEDULED").length}</strong>
                </div>
                <div>
                    <span>In progress</span>
                    <strong>{appointments.filter((item) => item.status === "IN_PROGRESS").length}</strong>
                </div>
                <div>
                    <span>Completed</span>
                    <strong>{appointments.filter((item) => item.status === "COMPLETED").length}</strong>
                </div>
            </div>

            <div className="appointments-controls">
                <div className="appointment-search">
                    <Search size={17} />
                    <input
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder="Search appointments..."
                    />
                </div>

                <select value={status} onChange={(event) => setStatus(event.target.value)}>
                    <option value="ALL">All statuses</option>
                    {Object.entries(statusLabels).map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                    ))}
                </select>

                <button
                    className="appointment-icon-button"
                    onClick={() => void loadData()}
                    aria-label="Refresh appointments"
                >
                    <RefreshCw size={17} />
                </button>
            </div>

            {error && <div className="appointments-error" role="alert">{error}</div>}
            {notice && <div className="appointments-notice" role="status">{notice}</div>}

            <div className="appointments-table-wrap">
                <table className="appointments-table">
                    <thead>
                        <tr>
                            <th>Patient</th>
                            <th>Doctor</th>
                            <th>Department</th>
                            <th>Date & time</th>
                            <th>Duration</th>
                            <th>Status</th>
                            <th>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {loading ? (
                            <tr><td colSpan={7} className="appointments-empty">Loading appointments...</td></tr>
                        ) : appointments.length === 0 ? (
                            <tr><td colSpan={7} className="appointments-empty">No appointments found.</td></tr>
                        ) : appointments.map((appointment) => (
                            <tr key={appointment.id}>
                                <td>
                                    <strong>{appointment.patient.firstName} {appointment.patient.lastName}</strong>
                                    <small>{appointment.patient.patientNo}</small>
                                </td>
                                <td>
                                    <strong>Dr. {appointment.doctor.employee.firstName} {appointment.doctor.employee.lastName}</strong>
                                    <small>{appointment.doctor.specialization || "General"}</small>
                                </td>
                                <td>{appointment.department.name}</td>
                                <td>
                                    <span className="appointment-date">
                                        <CalendarDays size={14} />
                                        {new Date(appointment.scheduledAt).toLocaleDateString()}
                                    </span>
                                    <small>{new Date(appointment.scheduledAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small>
                                </td>
                                <td>{appointment.durationMinutes} min</td>
                                <td>
                                    <span className={`appointment-status status-${appointment.status.toLowerCase()}`}>
                                        {statusLabels[appointment.status] ?? appointment.status}
                                    </span>
                                </td>
                                <td>
                                    <div className="appointment-actions">
                                        {canUpdate && appointment.status === "SCHEDULED" && (
                                            <button onClick={() => openEdit(appointment)} title="Edit appointment">
                                                <Pencil size={15} />
                                            </button>
                                        )}

                                        {canUpdate && (nextStatuses[appointment.status] ?? []).length > 0 && (
                                            <select
                                                aria-label="Update appointment status"
                                                defaultValue=""
                                                onChange={(event) => {
                                                    if (event.target.value) {
                                                        void updateStatus(appointment, event.target.value);
                                                        event.target.value = "";
                                                    }
                                                }}
                                            >
                                                <option value="">Update status</option>
                                                {(nextStatuses[appointment.status] ?? []).map((next) => (
                                                    <option key={next} value={next}>{statusLabels[next]}</option>
                                                ))}
                                            </select>
                                        )}
                                    </div>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {modalOpen && (
                <div className="appointment-modal-backdrop">
                    <section className="appointment-modal" role="dialog" aria-modal="true">
                        <header>
                            <div>
                                <p className="page-kicker">APPOINTMENT MANAGEMENT</p>
                                <h2>{editing ? "Reschedule appointment" : "Schedule an appointment"}</h2>
                            </div>
                            <button type="button" onClick={() => setModalOpen(false)} aria-label="Close">
                                <X size={20} />
                            </button>
                        </header>

                        <form onSubmit={saveAppointment}>
                            <div className="appointment-form-grid">
                                <label>
                                    Patient
                                    <select
                                        required
                                        value={form.patientId}
                                        onChange={(event) => setForm({ ...form, patientId: event.target.value })}
                                    >
                                        <option value="">Select patient</option>
                                        {patients.map((patient) => (
                                            <option key={patient.id} value={patient.id}>
                                                {patient.patientNo} — {patient.firstName} {patient.lastName}
                                            </option>
                                        ))}
                                    </select>
                                </label>

                                <label>
                                    Department
                                    <select
                                        required
                                        value={form.departmentId}
                                        onChange={(event) =>
                                            setForm({ ...form, departmentId: event.target.value, doctorId: "" })
                                        }
                                    >
                                        <option value="">Select department</option>
                                        {departments.map((department) => (
                                            <option key={department.id} value={department.id}>
                                                {department.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>

                                <label className="appointment-form-wide">
                                    Doctor
                                    <select
                                        required
                                        value={form.doctorId}
                                        onChange={(event) => setForm({ ...form, doctorId: event.target.value })}
                                        disabled={!form.departmentId}
                                    >
                                        <option value="">Select doctor</option>
                                        {availableDoctors.map((doctor) => (
                                            <option key={doctor.id} value={doctor.id}>
                                                Dr. {doctor.employee.firstName} {doctor.employee.lastName}
                                                {doctor.specialization ? ` — ${doctor.specialization}` : ""}
                                            </option>
                                        ))}
                                    </select>
                                </label>

                                <label>
                                    Appointment date and time
                                    <input
                                        type="datetime-local"
                                        required
                                        min={localDateTime(new Date().toISOString())}
                                        value={form.scheduledAt}
                                        onChange={(event) => setForm({ ...form, scheduledAt: event.target.value })}
                                    />
                                </label>

                                <label>
                                    Duration
                                    <select
                                        value={form.durationMinutes}
                                        onChange={(event) =>
                                            setForm({ ...form, durationMinutes: Number(event.target.value) })
                                        }
                                    >
                                        {[10, 15, 20, 30, 45, 60, 90, 120, 180, 240].map((minutes) => (
                                            <option key={minutes} value={minutes}>{minutes} minutes</option>
                                        ))}
                                    </select>
                                </label>

                                <label className="appointment-form-wide">
                                    Reason for visit
                                    <input
                                        maxLength={500}
                                        value={form.reason}
                                        onChange={(event) => setForm({ ...form, reason: event.target.value })}
                                        placeholder="Enter the reason for the appointment"
                                    />
                                </label>

                                <label className="appointment-form-wide">
                                    Notes
                                    <textarea
                                        rows={3}
                                        maxLength={2000}
                                        value={form.notes}
                                        onChange={(event) => setForm({ ...form, notes: event.target.value })}
                                        placeholder="Additional appointment notes"
                                    />
                                </label>
                            </div>

                            {error && <div className="appointments-error">{error}</div>}

                            <footer>
                                <button
                                    type="button"
                                    className="appointment-secondary-button"
                                    onClick={() => setModalOpen(false)}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="appointment-primary-button"
                                    disabled={saving}
                                >
                                    {saving ? "Saving..." : editing ? "Save changes" : "Schedule appointment"}
                                </button>
                            </footer>
                        </form>
                    </section>
                </div>
            )}
        </section>
    );
}