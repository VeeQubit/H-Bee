import { useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";
import { Plus, RefreshCw, Search, Eye, X, ClipboardList } from "lucide-react";

const api = axios.create({ baseURL: import.meta.env.VITE_API_URL });

type Patient = {
  id: string;
  patientNo: string;
  firstName: string;
  lastName: string;
  phone?: string | null;
  status?: string;
};

type Doctor = {
  id: string;
  specialization?: string | null;
  employee?: {
    firstName: string;
    lastName: string;
    status?: string;
  };
};

type MedicalRecord = {
  id: string;
  patientId: string;
  doctorId: string;
  appointmentId?: string | null;
  admissionId?: string | null;
  diagnosis: string;
  treatmentPlan?: string | null;
  notes?: string | null;
  recordedAt: string;
  patient: Patient;
  doctor: Doctor;
  appointment?: { id: string; scheduledAt: string; status: string } | null;
  admission?: { id: string; admissionNo: string; status: string } | null;
};

type FormData = {
  patientId: string;
  doctorId: string;
  diagnosis: string;
  treatmentPlan: string;
  notes: string;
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

const emptyForm: FormData = {
  patientId: "",
  doctorId: "",
  diagnosis: "",
  treatmentPlan: "",
  notes: "",
};

export default function MedicalRecordsPage({
  token,
  permissions,
  roles,
}: {
  token: string;
  permissions: string[];
  roles: Array<string | { code?: string; name?: string }>;
}) {
  const [records, setRecords] = useState<MedicalRecord[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [search, setSearch] = useState("");
  const [, setSelected] = useState<MedicalRecord | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [details, setDetails] = useState<MedicalRecord | null>(null);
  const [form, setForm] = useState<FormData>(emptyForm);

  const roleCodes = roles.map((role) =>
    typeof role === "string" ? role : role.code ?? ""
  );

  const isDoctor = roleCodes.includes("DOCTOR");
  const canRead = permissions.some((p) =>
    ["medical_records.read", "medical_records.manage"].includes(p)
  );
  const canCreate = permissions.includes("medical_records.manage");

  const headers = useMemo(
    () => ({ Authorization: `Bearer ${token}` }),
    [token]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const requests = [
        api.get("/medical-records", { headers }),
        api.get("/patients?page=1&pageSize=200&status=ACTIVE", { headers }),
      ];

      if (!isDoctor) {
        requests.push(api.get("/doctors", { headers }));
      }

      const responses = await Promise.all(requests);

      setRecords(asArray<MedicalRecord>(unwrap(responses[0])));
      setPatients(asArray<Patient>(unwrap(responses[1])));

      if (!isDoctor) {
        setDoctors(asArray<Doctor>(unwrap(responses[2])));
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [headers, isDoctor]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();

    if (!term) return records;

    return records.filter((record) => {
      const patientName =
        `${record.patient?.firstName ?? ""} ${record.patient?.lastName ?? ""}`;

      const doctorName =
        `${record.doctor?.employee?.firstName ?? ""} ${record.doctor?.employee?.lastName ?? ""}`;

      return (
        (record.patient?.patientNo ?? "").toLowerCase().includes(term) ||
        patientName.toLowerCase().includes(term) ||
        record.diagnosis.toLowerCase().includes(term) ||
        doctorName.toLowerCase().includes(term)
      );
    });
  }, [records, search]);

  function openCreate() {
    setSelected(null);
    setForm(emptyForm);
    setError("");
    setSuccess("");
    setModalOpen(true);
  }

  function closeModal() {
    if (saving) return;
    setModalOpen(false);
    setSelected(null);
  }

  async function submitForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    setSaving(true);
    setError("");
    setSuccess("");

    try {
      await api.post(
        "/medical-records",
        {
          patientId: form.patientId,
          ...(isDoctor ? {} : { doctorId: form.doctorId }),
          diagnosis: form.diagnosis.trim(),
          treatmentPlan: form.treatmentPlan.trim() || null,
          notes: form.notes.trim() || null,
        },
        { headers }
      );

      setSuccess("Medical record created successfully.");
      setModalOpen(false);
      setForm(emptyForm);
      await loadData();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function viewDetails(record: MedicalRecord) {
    setError("");

    try {
      const response = await api.get(
        `/medical-records/${record.id}`,
        { headers }
      );
      setDetails(unwrap<MedicalRecord>(response));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (!canRead) {
    return (
      <section className="medical-records-page">
        <div className="medical-records-alert error">
          You do not have permission to view medical records.
        </div>
      </section>
    );
  }

  return (
    <section className="medical-records-page">
      <div className="medical-records-toolbar">
        <div>
          <p className="medical-records-eyebrow">CLINICAL MANAGEMENT</p>
          <h2>Medical Records</h2>
          <p className="medical-records-subtitle">
            Review patient clinical history, diagnoses and treatment plans.
          </p>
        </div>

        <div className="medical-records-toolbar-actions">
          <button
            className="medical-records-secondary-btn"
            onClick={() => void loadData()}
            disabled={loading}
          >
            <RefreshCw size={16} /> Refresh
          </button>

          {canCreate && (
            <button
              className="medical-records-primary-btn"
              onClick={openCreate}
            >
              <Plus size={17} /> New medical record
            </button>
          )}
        </div>
      </div>

      {error && <div className="medical-records-alert error">{error}</div>}
      {success && <div className="medical-records-alert success">{success}</div>}

      <div className="medical-records-summary">
        <div className="medical-records-stat">
          <span>Total medical records</span>
          <strong>{records.length}</strong>
        </div>
        <div className="medical-records-stat">
          <span>Patients with records</span>
          <strong>{new Set(records.map((record) => record.patientId)).size}</strong>
        </div>
        <div className="medical-records-stat">
          <span>Today's records</span>
          <strong>
            {records.filter((record) =>
              new Date(record.recordedAt).toDateString() === new Date().toDateString()
            ).length}
          </strong>
        </div>
      </div>

      <div className="medical-records-controls">
        <div className="medical-records-search">
          <Search size={17} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search patient, diagnosis or doctor..."
          />
        </div>
      </div>

      <div className="medical-records-table-wrap">
        <table className="medical-records-table">
          <thead>
            <tr>
              <th>Patient</th>
              <th>Diagnosis</th>
              <th>Doctor</th>
              <th>Recorded date</th>
              <th>Visit link</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} className="medical-records-empty">
                  Loading medical records...
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="medical-records-empty">
                  <ClipboardList size={24} />
                  <strong>No medical records found</strong>
                  <span>Records will appear here when they are created.</span>
                </td>
              </tr>
            ) : (
              filtered.map((record) => (
                <tr key={record.id}>
                  <td>
                    <strong>
                      {record.patient?.firstName} {record.patient?.lastName}
                    </strong>
                    <small>{record.patient?.patientNo}</small>
                  </td>
                  <td>
                    <span className="medical-records-diagnosis">
                      {record.diagnosis}
                    </span>
                  </td>
                  <td>
                    {record.doctor?.employee
                      ? `Dr. ${record.doctor.employee.firstName} ${record.doctor.employee.lastName}`
                      : "—"}
                  </td>
                  <td>{new Date(record.recordedAt).toLocaleString()}</td>
                  <td>
                    {record.appointment
                      ? "Appointment"
                      : record.admission
                        ? record.admission.admissionNo
                        : "General"}
                  </td>
                  <td>
                    <div className="medical-records-row-actions">
                      <button
                        title="View medical record"
                        onClick={() => void viewDetails(record)}
                      >
                        <Eye size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {modalOpen && (
        <div
          className="medical-records-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeModal();
          }}
        >
          <section className="medical-records-modal">
            <div className="medical-records-modal-heading">
              <div>
                <p className="medical-records-eyebrow">CLINICAL DOCUMENTATION</p>
                <h3>New medical record</h3>
              </div>
              <button
                className="medical-records-close"
                onClick={closeModal}
                disabled={saving}
                aria-label="Close"
              >
                <X size={19} />
              </button>
            </div>

            <form onSubmit={submitForm}>
              <div className="medical-records-form-grid">
                <label className="medical-records-form-wide">
                  Patient *
                  <select
                    required
                    value={form.patientId}
                    onChange={(event) =>
                      setForm({ ...form, patientId: event.target.value })
                    }
                  >
                    <option value="">Select patient</option>
                    {patients.map((patient) => (
                      <option key={patient.id} value={patient.id}>
                        {patient.patientNo} — {patient.firstName} {patient.lastName}
                      </option>
                    ))}
                  </select>
                </label>

                {!isDoctor && (
                  <label className="medical-records-form-wide">
                    Doctor *
                    <select
                      required
                      value={form.doctorId}
                      onChange={(event) =>
                        setForm({ ...form, doctorId: event.target.value })
                      }
                    >
                      <option value="">Select doctor</option>
                      {doctors
                        .filter((doctor) => doctor.employee?.status !== "INACTIVE")
                        .map((doctor) => (
                          <option key={doctor.id} value={doctor.id}>
                            Dr. {doctor.employee?.firstName} {doctor.employee?.lastName}
                          </option>
                        ))}
                    </select>
                  </label>
                )}

                <label className="medical-records-form-wide">
                  Diagnosis *
                  <textarea
                    required
                    minLength={1}
                    maxLength={5000}
                    rows={4}
                    value={form.diagnosis}
                    onChange={(event) =>
                      setForm({ ...form, diagnosis: event.target.value })
                    }
                    placeholder="Enter the clinical diagnosis..."
                  />
                </label>

                <label className="medical-records-form-wide">
                  Treatment plan
                  <textarea
                    maxLength={10000}
                    rows={4}
                    value={form.treatmentPlan}
                    onChange={(event) =>
                      setForm({ ...form, treatmentPlan: event.target.value })
                    }
                    placeholder="Describe the recommended treatment..."
                  />
                </label>

                <label className="medical-records-form-wide">
                  Clinical notes
                  <textarea
                    maxLength={10000}
                    rows={3}
                    value={form.notes}
                    onChange={(event) =>
                      setForm({ ...form, notes: event.target.value })
                    }
                    placeholder="Additional clinical observations..."
                  />
                </label>
              </div>

              <div className="medical-records-modal-footer">
                <button
                  type="button"
                  className="medical-records-secondary-btn"
                  onClick={closeModal}
                  disabled={saving}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="medical-records-primary-btn"
                  disabled={saving}
                >
                  {saving ? "Saving..." : "Save medical record"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {details && (
        <div
          className="medical-records-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDetails(null);
          }}
        >
          <section className="medical-records-modal medical-records-details-modal">
            <div className="medical-records-modal-heading">
              <div>
                <p className="medical-records-eyebrow">PATIENT CLINICAL HISTORY</p>
                <h3>Medical record details</h3>
              </div>
              <button
                className="medical-records-close"
                onClick={() => setDetails(null)}
                aria-label="Close"
              >
                <X size={19} />
              </button>
            </div>

            <div className="medical-records-detail-grid">
              <div>
                <span>Patient</span>
                <strong>
                  {details.patient?.firstName} {details.patient?.lastName}
                </strong>
              </div>
              <div>
                <span>Patient number</span>
                <strong>{details.patient?.patientNo}</strong>
              </div>
              <div>
                <span>Doctor</span>
                <strong>
                  {details.doctor?.employee
                    ? `Dr. ${details.doctor.employee.firstName} ${details.doctor.employee.lastName}`
                    : "—"}
                </strong>
              </div>
              <div>
                <span>Recorded at</span>
                <strong>{new Date(details.recordedAt).toLocaleString()}</strong>
              </div>
              <div className="medical-records-detail-wide">
                <span>Diagnosis</span>
                <strong>{details.diagnosis}</strong>
              </div>
              <div className="medical-records-detail-wide">
                <span>Treatment plan</span>
                <strong>{details.treatmentPlan || "Not provided"}</strong>
              </div>
              <div className="medical-records-detail-wide">
                <span>Clinical notes</span>
                <strong>{details.notes || "No additional notes"}</strong>
              </div>
              <div>
                <span>Appointment</span>
                <strong>
                  {details.appointment
                    ? new Date(details.appointment.scheduledAt).toLocaleString()
                    : "Not linked"}
                </strong>
              </div>
              <div>
                <span>Admission</span>
                <strong>{details.admission?.admissionNo ?? "Not linked"}</strong>
              </div>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}

