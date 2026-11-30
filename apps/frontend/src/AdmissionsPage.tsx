import { useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";
import {
  Plus, RefreshCw, Search, Pencil, X,
  ArrowRightLeft, LogOut, Eye
} from "lucide-react";

const api = axios.create({ baseURL: import.meta.env.VITE_API_URL });

type Patient = {
  id: string;
  patientNo: string;
  firstName: string;
  lastName: string;
  phone?: string | null;
  status?: string;
};

type Department = {
  id: string;
  code: string;
  name: string;
};

type Doctor = {
  id: string;
  departmentId: string;
  employee?: {
    firstName: string;
    lastName: string;
    employeeNo?: string;
    status?: string;
  };
};

type Admission = {
  id: string;
  admissionNo: string;
  patientId: string;
  departmentId: string;
  attendingDoctorId?: string | null;
  reason: string;
  bedNumber?: string | null;
  status: "ADMITTED" | "DISCHARGED" | "TRANSFERRED";
  admittedAt: string;
  dischargedAt?: string | null;
  patient: Patient;
  department: Department;
  attendingDoctor?: Doctor | null;
};

type FormMode = "create" | "edit" | "transfer";

type AdmissionForm = {
  patientId: string;
  departmentId: string;
  attendingDoctorId: string;
  reason: string;
  bedNumber: string;
  admittedAt: string;
};

function unwrap<T>(response: any): T {
  return response?.data?.data ?? response?.data;
}

function asArray<T>(value: any): T[] {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.patients)) return value.patients;
  if (Array.isArray(value?.items)) return value.items;
  if (Array.isArray(value?.data)) return value.data;
  return [];
}

function errorMessage(error: any) {
  return error?.response?.data?.message
    ?? error?.message
    ?? "Something went wrong. Please try again.";
}

function localDateTime(value?: string) {
  const date = value ? new Date(value) : new Date();
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

const emptyForm: AdmissionForm = {
  patientId: "",
  departmentId: "",
  attendingDoctorId: "",
  reason: "",
  bedNumber: "",
  admittedAt: localDateTime(),
};

export default function AdmissionsPage({
  token,
  permissions,
}: {
  token: string;
  permissions: string[];
}) {
  const [admissions, setAdmissions] = useState<Admission[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [mode, setMode] = useState<FormMode | null>(null);
  const [selected, setSelected] = useState<Admission | null>(null);
  const [details, setDetails] = useState<Admission | null>(null);
  const [form, setForm] = useState<AdmissionForm>(emptyForm);

  const canRead = permissions.some((p) =>
    ["admissions.read", "admissions.manage"].includes(p)
  );
  const canCreate = permissions.some((p) =>
    ["admissions.create", "admissions.manage"].includes(p)
  );
  const canUpdate = permissions.some((p) =>
    ["admissions.update", "admissions.manage"].includes(p)
  );

  const headers = useMemo(
    () => ({ Authorization: `Bearer ${token}` }),
    [token]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const [admissionResponse, patientResponse, departmentResponse, doctorResponse] =
        await Promise.all([
          api.get("/admissions", { headers }),
          api.get("/patients?page=1&pageSize=200&status=ACTIVE", { headers }),
          api.get("/departments", { headers }),
          api.get("/doctors", { headers }),
        ]);

      setAdmissions(asArray<Admission>(unwrap(admissionResponse)));
      setPatients(asArray<Patient>(unwrap(patientResponse)));
      setDepartments(asArray<Department>(unwrap(departmentResponse)));
      setDoctors(asArray<Doctor>(unwrap(doctorResponse)));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [headers]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();

    return admissions.filter((item) => {
      const matchesStatus =
        statusFilter === "ALL" || item.status === statusFilter;

      const patientName =
        `${item.patient?.firstName ?? ""} ${item.patient?.lastName ?? ""}`;

      const matchesSearch =
        !term ||
        item.admissionNo.toLowerCase().includes(term) ||
        (item.patient?.patientNo ?? "").toLowerCase().includes(term) ||
        patientName.toLowerCase().includes(term) ||
        (item.bedNumber ?? "").toLowerCase().includes(term) ||
        (item.department?.name ?? "").toLowerCase().includes(term);

      return matchesStatus && matchesSearch;
    });
  }, [admissions, search, statusFilter]);

  const activeCount = admissions.filter((a) => a.status === "ADMITTED").length;
  const dischargedCount = admissions.filter((a) => a.status === "DISCHARGED").length;
  const transferredCount = admissions.filter((a) => a.status === "TRANSFERRED").length;

  const availableDoctors = doctors.filter(
    (doctor) =>
      doctor.departmentId === form.departmentId &&
      doctor.employee?.status !== "INACTIVE"
  );

  function openCreate() {
    setSelected(null);
    setForm({ ...emptyForm, admittedAt: localDateTime() });
    setMode("create");
    setError("");
    setSuccess("");
  }

  function openEdit(item: Admission) {
    setSelected(item);
    setForm({
      patientId: item.patientId,
      departmentId: item.departmentId,
      attendingDoctorId: item.attendingDoctorId ?? "",
      reason: item.reason,
      bedNumber: item.bedNumber ?? "",
      admittedAt: localDateTime(item.admittedAt),
    });
    setMode("edit");
    setError("");
    setSuccess("");
  }

  function openTransfer(item: Admission) {
    setSelected(item);
    setForm({
      patientId: item.patientId,
      departmentId: "",
      attendingDoctorId: "",
      reason: item.reason,
      bedNumber: "",
      admittedAt: localDateTime(),
    });
    setMode("transfer");
    setError("");
    setSuccess("");
  }

  function closeModal() {
    if (saving) return;
    setMode(null);
    setSelected(null);
  }

  async function submitForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    setSaving(true);
    setError("");
    setSuccess("");

    const doctorId = form.attendingDoctorId || null;

    try {
      if (mode === "create") {
        await api.post(
          "/admissions",
          {
            patientId: form.patientId,
            departmentId: form.departmentId,
            attendingDoctorId: doctorId,
            reason: form.reason.trim(),
            bedNumber: form.bedNumber.trim() || null,
            admittedAt: new Date(form.admittedAt).toISOString(),
          },
          { headers }
        );
        setSuccess("Patient admitted successfully.");
      } else if (mode === "edit" && selected) {
        await api.patch(
          `/admissions/${selected.id}`,
          {
            attendingDoctorId: doctorId,
            reason: form.reason.trim(),
            bedNumber: form.bedNumber.trim() || null,
          },
          { headers }
        );
        setSuccess("Admission updated successfully.");
      } else if (mode === "transfer" && selected) {
        await api.patch(
          `/admissions/${selected.id}/transfer`,
          {
            departmentId: form.departmentId,
            attendingDoctorId: doctorId,
            reason: form.reason.trim() || undefined,
            bedNumber: form.bedNumber.trim() || null,
          },
          { headers }
        );
        setSuccess("Patient transferred successfully.");
      }

      setMode(null);
      setSelected(null);
      await loadData();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function discharge(item: Admission) {
    const confirmed = window.confirm(
      `Discharge ${item.patient?.firstName ?? "this patient"} ${item.patient?.lastName ?? ""} (${item.admissionNo})?`
    );
    if (!confirmed) return;

    setError("");
    setSuccess("");

    try {
      await api.patch(
        `/admissions/${item.id}/discharge`,
        {},
        { headers }
      );
      setSuccess("Patient discharged successfully.");
      await loadData();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function viewDetails(item: Admission) {
    try {
      const response = await api.get(`/admissions/${item.id}`, { headers });
      setDetails(unwrap<Admission>(response));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (!canRead) {
    return (
      <section className="admissions-page">
        <div className="admissions-alert error">
          You do not have permission to view admissions.
        </div>
      </section>
    );
  }

  return (
    <section className="admissions-page">
      <div className="admissions-toolbar">
        <div>
          <p className="admissions-eyebrow">HOSPITAL OPERATIONS</p>
          <h2>Patient Admissions</h2>
          <p className="admissions-subtitle">
            Manage inpatient admissions, transfers and discharges.
          </p>
        </div>
        <div className="admissions-toolbar-actions">
          <button className="admissions-secondary-btn" onClick={loadData} disabled={loading}>
            <RefreshCw size={16} /> Refresh
          </button>
          {canCreate && (
            <button className="admissions-primary-btn" onClick={openCreate}>
              <Plus size={17} /> New admission
            </button>
          )}
        </div>
      </div>

      {error && <div className="admissions-alert error">{error}</div>}
      {success && <div className="admissions-alert success">{success}</div>}

      <div className="admissions-summary">
        <div className="admissions-stat">
          <span>Currently admitted</span>
          <strong>{activeCount}</strong>
        </div>
        <div className="admissions-stat">
          <span>Discharged</span>
          <strong>{dischargedCount}</strong>
        </div>
        <div className="admissions-stat">
          <span>Transferred</span>
          <strong>{transferredCount}</strong>
        </div>
        <div className="admissions-stat">
          <span>Total records</span>
          <strong>{admissions.length}</strong>
        </div>
      </div>

      <div className="admissions-controls">
        <div className="admissions-search">
          <Search size={17} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search admission, patient, bed or department..."
          />
        </div>
        <select
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value)}
          aria-label="Filter admission status"
        >
          <option value="ALL">All statuses</option>
          <option value="ADMITTED">Admitted</option>
          <option value="DISCHARGED">Discharged</option>
          <option value="TRANSFERRED">Transferred</option>
        </select>
      </div>

      <div className="admissions-table-wrap">
        <table className="admissions-table">
          <thead>
            <tr>
              <th>Admission</th>
              <th>Patient</th>
              <th>Department</th>
              <th>Doctor</th>
              <th>Bed</th>
              <th>Admitted date</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={8} className="admissions-empty">Loading admissions...</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={8} className="admissions-empty">No admission records found.</td></tr>
            ) : filtered.map((item) => {
              const doctorName = item.attendingDoctor?.employee
                ? `${item.attendingDoctor.employee.firstName} ${item.attendingDoctor.employee.lastName}`
                : "Not assigned";

              return (
                <tr key={item.id}>
                  <td>
                    <strong>{item.admissionNo}</strong>
                    <small>{item.patient?.patientNo}</small>
                  </td>
                  <td>
                    <strong>{item.patient?.firstName} {item.patient?.lastName}</strong>
                    <small>{item.patient?.phone || "No phone"}</small>
                  </td>
                  <td>{item.department?.name ?? "—"}</td>
                  <td>{doctorName}</td>
                  <td>{item.bedNumber || "—"}</td>
                  <td>{new Date(item.admittedAt).toLocaleDateString()}</td>
                  <td>
                    <span className={`admissions-status ${item.status.toLowerCase()}`}>
                      {item.status}
                    </span>
                  </td>
                  <td>
                    <div className="admissions-row-actions">
                      <button title="View details" onClick={() => viewDetails(item)}>
                        <Eye size={16} />
                      </button>
                      {canUpdate && item.status === "ADMITTED" && (
                        <>
                          <button title="Edit admission" onClick={() => openEdit(item)}>
                            <Pencil size={16} />
                          </button>
                          <button title="Transfer patient" onClick={() => openTransfer(item)}>
                            <ArrowRightLeft size={16} />
                          </button>
                          <button title="Discharge patient" onClick={() => discharge(item)}>
                            <LogOut size={16} />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {mode && (
        <div className="admissions-overlay" onMouseDown={(event) => {
          if (event.target === event.currentTarget) closeModal();
        }}>
          <div className="admissions-modal">
            <div className="admissions-modal-heading">
              <div>
                <p className="admissions-eyebrow">
                  {mode === "create" ? "INPATIENT REGISTRATION" : mode === "edit" ? "UPDATE RECORD" : "DEPARTMENT TRANSFER"}
                </p>
                <h3>
                  {mode === "create" ? "New admission" : mode === "edit" ? "Edit admission" : "Transfer patient"}
                </h3>
              </div>
              <button className="admissions-close" onClick={closeModal} disabled={saving}>
                <X size={19} />
              </button>
            </div>

            {mode === "transfer" && selected && (
              <div className="admissions-transfer-note">
                Transferring {selected.patient?.firstName} {selected.patient?.lastName}.
                A new admission record will be created in the destination department.
              </div>
            )}

            <form onSubmit={submitForm}>
              <div className="admissions-form-grid">
                {mode === "create" && (
                  <label>
                    Patient *
                    <select required value={form.patientId}
                      onChange={(event) => setForm({ ...form, patientId: event.target.value })}>
                      <option value="">Select patient</option>
                      {patients.map((patient) => (
                        <option key={patient.id} value={patient.id}>
                          {patient.patientNo} — {patient.firstName} {patient.lastName}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <label>
                  {mode === "transfer" ? "Destination department *" : "Department *"}
                  <select required value={form.departmentId}
                    onChange={(event) => setForm({ ...form, departmentId: event.target.value, attendingDoctorId: "" })}
                    disabled={mode === "edit"}>
                    <option value="">Select department</option>
                    {departments.map((department) => (
                      <option key={department.id} value={department.id}>
                        {department.name} ({department.code})
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  Attending doctor
                  <select value={form.attendingDoctorId}
                    onChange={(event) => setForm({ ...form, attendingDoctorId: event.target.value })}>
                    <option value="">Not assigned</option>
                    {availableDoctors.map((doctor) => (
                      <option key={doctor.id} value={doctor.id}>
                        {doctor.employee?.firstName} {doctor.employee?.lastName}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  Bed number
                  <input maxLength={50} value={form.bedNumber}
                    onChange={(event) => setForm({ ...form, bedNumber: event.target.value })}
                    placeholder="e.g. B-204" />
                </label>

                {mode === "create" && (
                  <label>
                    Admission date and time
                    <input type="datetime-local" value={form.admittedAt}
                      onChange={(event) => setForm({ ...form, admittedAt: event.target.value })} />
                  </label>
                )}

                <label className="admissions-form-wide">
                  Admission reason *
                  <textarea required minLength={1} maxLength={1000} rows={3}
                    value={form.reason}
                    onChange={(event) => setForm({ ...form, reason: event.target.value })}
                    placeholder="Enter the clinical reason for admission..." />
                </label>
              </div>

              <div className="admissions-modal-footer">
                <button type="button" className="admissions-secondary-btn" onClick={closeModal} disabled={saving}>
                  Cancel
                </button>
                <button type="submit" className="admissions-primary-btn" disabled={saving}>
                  {saving ? "Saving..." : mode === "create" ? "Register admission" : mode === "edit" ? "Save changes" : "Confirm transfer"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {details && (
        <div className="admissions-overlay" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setDetails(null);
        }}>
          <div className="admissions-modal admissions-details-modal">
            <div className="admissions-modal-heading">
              <div>
                <p className="admissions-eyebrow">ADMISSION DETAILS</p>
                <h3>{details.admissionNo}</h3>
              </div>
              <button className="admissions-close" onClick={() => setDetails(null)}>
                <X size={19} />
              </button>
            </div>
            <div className="admissions-detail-grid">
              <div><span>Patient</span><strong>{details.patient?.firstName} {details.patient?.lastName}</strong></div>
              <div><span>Patient number</span><strong>{details.patient?.patientNo}</strong></div>
              <div><span>Department</span><strong>{details.department?.name}</strong></div>
              <div><span>Doctor</span><strong>{details.attendingDoctor?.employee ? `${details.attendingDoctor.employee.firstName} ${details.attendingDoctor.employee.lastName}` : "Not assigned"}</strong></div>
              <div><span>Bed number</span><strong>{details.bedNumber || "Not assigned"}</strong></div>
              <div><span>Status</span><strong>{details.status}</strong></div>
              <div><span>Admitted at</span><strong>{new Date(details.admittedAt).toLocaleString()}</strong></div>
              <div><span>Discharged at</span><strong>{details.dischargedAt ? new Date(details.dischargedAt).toLocaleString() : "—"}</strong></div>
              <div className="admissions-detail-wide"><span>Reason</span><strong>{details.reason}</strong></div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
