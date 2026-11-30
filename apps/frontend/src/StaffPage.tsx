
import { useCallback, useEffect, useState } from "react";
import axios from "axios";
import {
    Users,
    UserPlus,
    CalendarCheck,
    ClipboardList,
    Search,
    RefreshCw,
    Check,
    X,
} from "lucide-react";

const api = axios.create({
    baseURL: import.meta.env.VITE_API_URL,
});

type Employee = {
    id: string;
    employeeNo: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    jobTitle: string;
    status: "ACTIVE" | "INACTIVE" | "ON_LEAVE";
    hiredAt: string | null;
    department?: { id: string; name: string } | null;
    user?: {
        id: string;
        username: string;
        email: string;
        status: string;
        roles: { role: { code: string; name: string } }[];
    } | null;
    doctor?: { id: string; licenseNumber: string } | null;
};

type Department = {
    id: string;
    name: string;
};

type Attendance = {
    id: string;
    date: string;
    status: "PRESENT" | "ABSENT" | "LATE" | "HALF_DAY";
    checkIn: string | null;
    checkOut: string | null;
    employee: {
        id: string;
        employeeNo: string;
        firstName: string;
        lastName: string;
    };
};

type LeaveRequest = {
    id: string;
    leaveType: string;
    startDate: string;
    endDate: string;
    reason: string | null;
    status: "PENDING" | "APPROVED" | "REJECTED";
    employee: {
        id: string;
        employeeNo: string;
        firstName: string;
        lastName: string;
    };
    reviewedBy?: { username: string } | null;
};

type Props = {
    token: string;
};

type Tab = "employees" | "attendance" | "leave";

function getError(error: any) {
    return (
        error.response?.data?.message ||
        error.message ||
        "Something went wrong. Please try again."
    );
}

function today() {
    return new Date().toISOString().slice(0, 10);
}

export default function StaffPage({ token }: Props) {
    const [activeTab, setActiveTab] = useState<Tab>("employees");
    const [employees, setEmployees] = useState<Employee[]>([]);
    const [attendance, setAttendance] = useState<Attendance[]>([]);
    const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
    const [departments, setDepartments] = useState<Department[]>([]);
    const [search, setSearch] = useState("");
    const [selectedDate, setSelectedDate] = useState(today());
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [showForm, setShowForm] = useState(false);

    const [employeeForm, setEmployeeForm] = useState({
        employeeNo: "",
        firstName: "",
        lastName: "",
        email: "",
        phone: "",
        jobTitle: "",
        departmentId: "",
        hiredAt: today(),
        status: "ACTIVE",
        createAccount: false,
        username: "",
        password: "",
        roleCode: "PHARMACIST",
    });

    const [attendanceForm, setAttendanceForm] = useState({
        employeeId: "",
        status: "PRESENT",
        checkIn: "08:00",
        checkOut: "17:00",
    });

    const [leaveForm, setLeaveForm] = useState({
        employeeId: "",
        leaveType: "ANNUAL",
        startDate: today(),
        endDate: today(),
        reason: "",
    });

    const headers = {
        Authorization: `Bearer ${token}`,
    };

    const loadEmployees = useCallback(async () => {
        const response = await api.get("/staff", { headers });
        setEmployees(response.data.data);
    }, [token]);

    const loadDepartments = useCallback(async () => {
        const response = await api.get("/departments", { headers });
        setDepartments(response.data.data);
    }, [token]);


    const loadAttendance = useCallback(async () => {
        const response = await api.get("/staff/attendance", {
            headers,
            params: { date: selectedDate },
        });
        setAttendance(response.data.data);
    }, [token, selectedDate]);

    const loadLeaveRequests = useCallback(async () => {
        const response = await api.get("/staff/leave-requests", { headers });
        setLeaveRequests(response.data.data);
    }, [token]);

    const loadData = useCallback(async () => {
        setLoading(true);
        setError("");

        try {
            await Promise.all([
                loadEmployees(),
                loadDepartments(),
                loadAttendance(),
                loadLeaveRequests(),
            ]);
        } catch (err) {
            setError(getError(err));
        } finally {
            setLoading(false);
        }
    }, [
        loadEmployees,
        loadDepartments,
        loadAttendance,
        loadLeaveRequests,
    ]);

    useEffect(() => {
        loadData();
    }, [loadData]);

    const updateEmployeeForm = (field: string, value: string | boolean) => {
        setEmployeeForm((current) => ({ ...current, [field]: value }));
    };

    const registerEmployee = async (event: React.FormEvent) => {
        event.preventDefault();
        setError("");
        setNotice("");

        try {
            const payload: any = {
                employeeNo: employeeForm.employeeNo.trim(),
                firstName: employeeForm.firstName.trim(),
                lastName: employeeForm.lastName.trim(),
                email: employeeForm.email.trim() || null,
                phone: employeeForm.phone.trim() || null,
                jobTitle: employeeForm.jobTitle.trim(),
                departmentId: employeeForm.departmentId.trim() || null,
                hiredAt: employeeForm.hiredAt
                    ? new Date(`${employeeForm.hiredAt}T00:00:00.000Z`).toISOString()
                    : null,
                status: employeeForm.status,
            };

            if (employeeForm.createAccount) {
                payload.account = {
                    username: employeeForm.username.trim(),
                    password: employeeForm.password,
                    roleCode: employeeForm.roleCode,
                };
            }

            await api.post("/staff", payload, { headers });

            setNotice("Employee registered successfully.");
            setShowForm(false);
            setEmployeeForm({
                employeeNo: "",
                firstName: "",
                lastName: "",
                email: "",
                phone: "",
                jobTitle: "",
                departmentId: "",
                hiredAt: today(),
                status: "ACTIVE",
                createAccount: false,
                username: "",
                password: "",
                roleCode: "PHARMACIST",
            });

            await loadEmployees();
        } catch (err) {
            setError(getError(err));
        }
    };

    const recordAttendance = async (event: React.FormEvent) => {
        event.preventDefault();
        setError("");
        setNotice("");

        try {
            const payload = {
                employeeId: attendanceForm.employeeId,
                date: selectedDate,
                status: attendanceForm.status,
                checkIn: attendanceForm.status === "ABSENT"
                    ? null
                    : new Date(`${selectedDate}T${attendanceForm.checkIn}:00`).toISOString(),
                checkOut: attendanceForm.status === "ABSENT"
                    ? null
                    : new Date(`${selectedDate}T${attendanceForm.checkOut}:00`).toISOString(),
            };

            await api.post("/staff/attendance", payload, { headers });

            setNotice("Attendance saved successfully.");
            await loadAttendance();
        } catch (err) {
            setError(getError(err));
        }
    };

    const submitLeave = async (event: React.FormEvent) => {
        event.preventDefault();
        setError("");
        setNotice("");

        try {
            await api.post(
                "/staff/leave-requests",
                {
                    ...leaveForm,
                    reason: leaveForm.reason.trim() || null,
                },
                { headers },
            );

            setNotice("Leave request submitted successfully.");
            setLeaveForm({
                employeeId: "",
                leaveType: "ANNUAL",
                startDate: today(),
                endDate: today(),
                reason: "",
            });

            await loadLeaveRequests();
        } catch (err) {
            setError(getError(err));
        }
    };

    const reviewLeave = async (
        requestId: string,
        status: "APPROVED" | "REJECTED",
    ) => {
        setError("");
        setNotice("");

        try {
            await api.patch(
                `/staff/leave-requests/${requestId}/review`,
                { status },
                { headers },
            );

            setNotice(`Leave request ${status.toLowerCase()} successfully.`);
            await loadLeaveRequests();
        } catch (err) {
            setError(getError(err));
        }
    };

    const filteredEmployees = employees.filter((employee) => {
        const query = search.toLowerCase();

        return [
            employee.employeeNo,
            employee.firstName,
            employee.lastName,
            employee.email ?? "",
            employee.jobTitle,
        ].some((value) => value.toLowerCase().includes(query));
    });

    const statusClass = (status: string) =>
        `staff-status staff-status-${status.toLowerCase()}`;

    return (
        <div className="staff-page">
            <div className="staff-summary-grid">
                <div className="staff-summary-card">
                    <div className="staff-summary-icon blue"><Users /></div>
                    <div><span>Total employees</span><strong>{employees.length}</strong></div>
                </div>
                <div className="staff-summary-card">
                    <div className="staff-summary-icon lavender"><CalendarCheck /></div>
                    <div><span>Attendance records</span><strong>{attendance.length}</strong></div>
                </div>
                <div className="staff-summary-card">
                    <div className="staff-summary-icon peach"><ClipboardList /></div>
                    <div>
                        <span>Pending leave requests</span>
                        <strong>{leaveRequests.filter((item) => item.status === "PENDING").length}</strong>
                    </div>
                </div>
            </div>

            <div className="staff-toolbar">
                <div className="staff-tabs">
                    <button className={activeTab === "employees" ? "active" : ""} onClick={() => setActiveTab("employees")}>
                        <Users size={17} /> Employees
                    </button>
                    <button className={activeTab === "attendance" ? "active" : ""} onClick={() => setActiveTab("attendance")}>
                        <CalendarCheck size={17} /> Attendance
                    </button>
                    <button className={activeTab === "leave" ? "active" : ""} onClick={() => setActiveTab("leave")}>
                        <ClipboardList size={17} /> Leave management
                    </button>
                </div>

                <button className="staff-refresh" onClick={loadData} disabled={loading}>
                    <RefreshCw size={16} /> Refresh
                </button>
            </div>

            {error && <div className="staff-alert error">{error}</div>}
            {notice && <div className="staff-alert success">{notice}</div>}

            {activeTab === "employees" && (
                <section className="staff-panel">
                    <div className="staff-panel-heading">
                        <div>
                            <h2>Employee directory</h2>
                            <p>Manage hospital employees and their system accounts.</p>
                        </div>
                        <button className="staff-primary-button" onClick={() => setShowForm(!showForm)}>
                            <UserPlus size={17} /> {showForm ? "Close form" : "Register employee"}
                        </button>
                    </div>

                    {showForm && (
                        <form className="staff-form" onSubmit={registerEmployee}>
                            <h3>Employee information</h3>
                            <div className="staff-form-grid">
                                <label>Employee number<input required value={employeeForm.employeeNo} onChange={(e) => updateEmployeeForm("employeeNo", e.target.value)} /></label>
                                <label>
                                    Job title
                                    <select
                                        required
                                        value={employeeForm.jobTitle}
                                        onChange={(e) =>
                                            updateEmployeeForm("jobTitle", e.target.value)
                                        }
                                    >
                                        <option value="">Select job title</option>
                                        <option value="Nurse">Nurse</option>
                                        <option value="Receptionist">Receptionist</option>
                                        <option value="Laboratory Staff">Laboratory Staff</option>
                                        <option value="Pharmacist">Pharmacist</option>
                                        <option value="Accountant">Accountant</option>
                                        <option value="Other Staff">Other Staff</option>
                                    </select>
                                </label>
                                <label>First name<input required value={employeeForm.firstName} onChange={(e) => updateEmployeeForm("firstName", e.target.value)} /></label>
                                <label>Last name<input required value={employeeForm.lastName} onChange={(e) => updateEmployeeForm("lastName", e.target.value)} /></label>
                                <label>Email<input type="email" value={employeeForm.email} onChange={(e) => updateEmployeeForm("email", e.target.value)} /></label>
                                <label>Phone<input value={employeeForm.phone} onChange={(e) => updateEmployeeForm("phone", e.target.value)} /></label>
                                <label>
                                    Department (optional)
                                    <select
                                        value={employeeForm.departmentId}
                                        onChange={(e) =>
                                            updateEmployeeForm("departmentId", e.target.value)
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
                                <label>Hire date<input type="date" value={employeeForm.hiredAt} onChange={(e) => updateEmployeeForm("hiredAt", e.target.value)} /></label>
                                <label>Status
                                    <select value={employeeForm.status} onChange={(e) => updateEmployeeForm("status", e.target.value)}>
                                        <option value="ACTIVE">Active</option>
                                        <option value="INACTIVE">Inactive</option>
                                        <option value="ON_LEAVE">On leave</option>
                                    </select>
                                </label>
                            </div>

                            <label className="staff-checkbox">
                                <input
                                    type="checkbox"
                                    checked={employeeForm.createAccount}
                                    onChange={(e) => updateEmployeeForm("createAccount", e.target.checked)}
                                />
                                Create a login account for this employee
                            </label>

                            {employeeForm.createAccount && (
                                <>
                                    <h3>Login account</h3>
                                    <div className="staff-form-grid">
                                        <label>Username<input required value={employeeForm.username} onChange={(e) => updateEmployeeForm("username", e.target.value)} /></label>
                                        <label>Temporary password<input type="password" minLength={12} required value={employeeForm.password} onChange={(e) => updateEmployeeForm("password", e.target.value)} /></label>
                                        <label>
                                            Hospital role
                                            <select
                                                value={employeeForm.roleCode}
                                                onChange={(e) =>
                                                    updateEmployeeForm("roleCode", e.target.value)
                                                }
                                            >
                                                <option value="NURSE">Nurse</option>
                                                <option value="RECEPTIONIST">Receptionist</option>
                                                <option value="LABORATORY_STAFF">Laboratory Staff</option>
                                                <option value="PHARMACIST">Pharmacist</option>
                                                <option value="ACCOUNTANT">Accountant</option>
                                            </select>
                                        </label>
                                    </div>
                                    <p className="staff-form-note">An email address is required to create a login account. Administrator accounts cannot be created through this form.</p>
                                </>
                            )}

                            <button className="staff-primary-button" type="submit">Save employee</button>
                        </form>
                    )}

                    <div className="staff-search">
                        <Search size={17} />
                        <input placeholder="Search by name, employee number, email or job title" value={search} onChange={(e) => setSearch(e.target.value)} />
                    </div>

                    <div className="staff-table-wrap">
                        <table className="staff-table">
                            <thead>
                                <tr><th>Employee</th><th>Job title</th><th>Department</th><th>Account</th><th>Status</th></tr>
                            </thead>
                            <tbody>
                                {filteredEmployees.map((employee) => (
                                    <tr key={employee.id}>
                                        <td>
                                            <strong>{employee.firstName} {employee.lastName}</strong>
                                            <span>{employee.employeeNo}</span>
                                        </td>
                                        <td>{employee.jobTitle}</td>
                                        <td>{employee.department?.name ?? "Not assigned"}</td>
                                        <td>
                                            {employee.user
                                                ? <span className="staff-account-linked">{employee.user.username}</span>
                                                : <span className="staff-muted">No login account</span>}
                                        </td>
                                        <td><span className={statusClass(employee.status)}>{employee.status.replace("_", " ")}</span></td>
                                    </tr>
                                ))}
                                {filteredEmployees.length === 0 && (
                                    <tr><td colSpan={5} className="staff-empty">No employees found.</td></tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            {activeTab === "attendance" && (
                <section className="staff-panel">
                    <div className="staff-panel-heading">
                        <div><h2>Attendance management</h2><p>Record and review daily employee attendance.</p></div>
                        <input type="date" value={selectedDate} onChange={(e) => setSelectedDate(e.target.value)} />
                    </div>

                    <form className="staff-inline-form" onSubmit={recordAttendance}>
                        <label>Employee
                            <select required value={attendanceForm.employeeId} onChange={(e) => setAttendanceForm({ ...attendanceForm, employeeId: e.target.value })}>
                                <option value="">Select employee</option>
                                {employees.map((employee) => (
                                    <option key={employee.id} value={employee.id}>
                                        {employee.employeeNo} — {employee.firstName} {employee.lastName}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>Status
                            <select value={attendanceForm.status} onChange={(e) => setAttendanceForm({ ...attendanceForm, status: e.target.value })}>
                                <option value="PRESENT">Present</option>
                                <option value="ABSENT">Absent</option>
                                <option value="LATE">Late</option>
                                <option value="HALF_DAY">Half day</option>
                            </select>
                        </label>
                        <label>Check in<input type="time" value={attendanceForm.checkIn} disabled={attendanceForm.status === "ABSENT"} onChange={(e) => setAttendanceForm({ ...attendanceForm, checkIn: e.target.value })} /></label>
                        <label>Check out<input type="time" value={attendanceForm.checkOut} disabled={attendanceForm.status === "ABSENT"} onChange={(e) => setAttendanceForm({ ...attendanceForm, checkOut: e.target.value })} /></label>
                        <button className="staff-primary-button" type="submit">Save attendance</button>
                    </form>

                    <div className="staff-table-wrap">
                        <table className="staff-table">
                            <thead><tr><th>Employee</th><th>Date</th><th>Check in</th><th>Check out</th><th>Status</th></tr></thead>
                            <tbody>
                                {attendance.map((item) => (
                                    <tr key={item.id}>
                                        <td><strong>{item.employee.firstName} {item.employee.lastName}</strong><span>{item.employee.employeeNo}</span></td>
                                        <td>{new Date(item.date).toLocaleDateString()}</td>
                                        <td>{item.checkIn ? new Date(item.checkIn).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</td>
                                        <td>{item.checkOut ? new Date(item.checkOut).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</td>
                                        <td><span className={statusClass(item.status)}>{item.status.replace("_", " ")}</span></td>
                                    </tr>
                                ))}
                                {attendance.length === 0 && <tr><td colSpan={5} className="staff-empty">No attendance records for this date.</td></tr>}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            {activeTab === "leave" && (
                <section className="staff-panel">
                    <div className="staff-panel-heading">
                        <div><h2>Leave management</h2><p>Submit leave requests and review pending applications.</p></div>
                    </div>

                    <form className="staff-form" onSubmit={submitLeave}>
                        <h3>Submit leave request</h3>
                        <div className="staff-form-grid">
                            <label>Employee
                                <select required value={leaveForm.employeeId} onChange={(e) => setLeaveForm({ ...leaveForm, employeeId: e.target.value })}>
                                    <option value="">Select employee</option>
                                    {employees.map((employee) => (
                                        <option key={employee.id} value={employee.id}>{employee.employeeNo} — {employee.firstName} {employee.lastName}</option>
                                    ))}
                                </select>
                            </label>
                            <label>Leave type
                                <select value={leaveForm.leaveType} onChange={(e) => setLeaveForm({ ...leaveForm, leaveType: e.target.value })}>
                                    <option value="ANNUAL">Annual</option>
                                    <option value="CASUAL">Casual</option>
                                    <option value="MEDICAL">Medical</option>
                                    <option value="MATERNITY">Maternity</option>
                                    <option value="OTHER">Other</option>
                                </select>
                            </label>
                            <label>Start date<input type="date" required value={leaveForm.startDate} onChange={(e) => setLeaveForm({ ...leaveForm, startDate: e.target.value })} /></label>
                            <label>End date<input type="date" required min={leaveForm.startDate} value={leaveForm.endDate} onChange={(e) => setLeaveForm({ ...leaveForm, endDate: e.target.value })} /></label>
                            <label className="staff-full-width">Reason<textarea value={leaveForm.reason} onChange={(e) => setLeaveForm({ ...leaveForm, reason: e.target.value })} maxLength={500} /></label>
                        </div>
                        <button className="staff-primary-button" type="submit">Submit request</button>
                    </form>

                    <div className="staff-table-wrap">
                        <table className="staff-table">
                            <thead><tr><th>Employee</th><th>Leave type</th><th>Period</th><th>Reason</th><th>Status</th><th>Actions</th></tr></thead>
                            <tbody>
                                {leaveRequests.map((request) => (
                                    <tr key={request.id}>
                                        <td><strong>{request.employee.firstName} {request.employee.lastName}</strong><span>{request.employee.employeeNo}</span></td>
                                        <td>{request.leaveType}</td>
                                        <td>{new Date(request.startDate).toLocaleDateString()} – {new Date(request.endDate).toLocaleDateString()}</td>
                                        <td>{request.reason || "—"}</td>
                                        <td><span className={statusClass(request.status)}>{request.status}</span></td>
                                        <td>
                                            {request.status === "PENDING" ? (
                                                <div className="staff-actions">
                                                    <button title="Approve" onClick={() => reviewLeave(request.id, "APPROVED")}><Check size={17} /></button>
                                                    <button title="Reject" onClick={() => reviewLeave(request.id, "REJECTED")}><X size={17} /></button>
                                                </div>
                                            ) : (
                                                <span className="staff-muted">{request.reviewedBy?.username ?? "Reviewed"}</span>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                                {leaveRequests.length === 0 && <tr><td colSpan={6} className="staff-empty">No leave requests found.</td></tr>}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            {loading && <p className="staff-loading">Loading staff information...</p>}
        </div>
    );
}
