import { useCallback, useEffect, useState } from "react";
import axios from "axios";
import { Search, Plus, RefreshCw, Pencil, X, UserRound, Phone, Mail, CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";

const api = axios.create({ baseURL: import.meta.env.VITE_API_URL });
type Patient = {
  id: string; patientNo: string; firstName: string; lastName: string;
  dateOfBirth: string | null; gender: string; bloodGroup: string | null;
  phone: string | null; email: string | null; address: string | null;
  emergencyName: string | null; emergencyPhone: string | null;
  status: "ACTIVE" | "INACTIVE" | "DECEASED"; registeredAt: string;
  _count?: { appointments: number; admissions: number; medicalRecords: number; documents?: number };

};
type PatientForm = Omit<Patient, "id" | "patientNo" | "registeredAt" | "_count" | "dateOfBirth"> & { dateOfBirth: string };
const emptyForm: PatientForm = {
  firstName: "", lastName: "", dateOfBirth: "", gender: "UNKNOWN", bloodGroup: "",
  phone: "", email: "", address: "", emergencyName: "", emergencyPhone: "", status: "ACTIVE",
};

export default function PatientsPage({ token, permissions }: { token: string; permissions: string[] }) {
  const [patients, setPatients] = useState<Patient[]>([]);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("ALL");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Patient | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<PatientForm>(emptyForm);
  const [selected, setSelected] = useState<Patient | null>(null);
  const pageSize = 10;
  const canCreate = permissions.includes("patients.create");
  const canUpdate = permissions.includes("patients.update");

  const loadPatients = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const response = await api.get("/patients", {
        params: { search, status, page, pageSize },
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = response.data.data;
      setPatients(data.patients); setTotal(data.pagination.total);
    } catch (err: any) {
      setError(err.response?.data?.message || "Unable to load patient records.");
    } finally { setLoading(false); }
  }, [page, pageSize, search, status, token]);

  useEffect(() => { void loadPatients(); }, [loadPatients]);

  const openCreate = () => { setEditing(null); setForm(emptyForm); setFormOpen(true); };
  const openEdit = (patient: Patient) => {
    setEditing(patient);
    setForm({
      firstName: patient.firstName, lastName: patient.lastName,
      dateOfBirth: patient.dateOfBirth ? patient.dateOfBirth.slice(0, 10) : "",
      gender: patient.gender, bloodGroup: patient.bloodGroup || "", phone: patient.phone || "",
      email: patient.email || "", address: patient.address || "", emergencyName: patient.emergencyName || "",
      emergencyPhone: patient.emergencyPhone || "", status: patient.status,
    });
    setFormOpen(true);
  };

  const savePatient = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setSaving(true); setError("");
    try {
      const payload = { ...form, dateOfBirth: form.dateOfBirth || null, bloodGroup: form.bloodGroup || null, phone: form.phone || null, email: form.email || null, address: form.address || null, emergencyName: form.emergencyName || null, emergencyPhone: form.emergencyPhone || null };
      if (editing) await api.patch(`/patients/${editing.id}`, payload, { headers: { Authorization: `Bearer ${token}` } });
      else await api.post("/patients", payload, { headers: { Authorization: `Bearer ${token}` } });
      setFormOpen(false); await loadPatients();
    } catch (err: any) {
      setError(err.response?.data?.message || "Unable to save patient details.");
    } finally { setSaving(false); }
  };

  const viewPatient = async (patient: Patient) => {
    try {
      const response = await api.get(`/patients/${patient.id}`, { headers: { Authorization: `Bearer ${token}` } });
      setSelected(response.data.data);
    } catch (err: any) { setError(err.response?.data?.message || "Unable to open patient record."); }
  };

  return <section className="patients-workspace">
    <div className="patients-toolbar">
      <div><p className="page-kicker">PATIENT SERVICES</p><h2>Patient records</h2><p>Register patients and maintain their hospital records.</p></div>
      {canCreate && <button className="patient-primary-button" onClick={openCreate}><Plus size={17}/> Register patient</button>}
    </div>
    <div className="patients-controls">
      <div className="patient-search"><Search size={17}/><input value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} placeholder="Search patient number, name, phone or email" /></div>
      <select value={status} onChange={e => { setStatus(e.target.value); setPage(1); }} aria-label="Filter by patient status"><option value="ALL">All statuses</option><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="DECEASED">Deceased</option></select>
      <button className="patient-icon-button" onClick={() => void loadPatients()} aria-label="Refresh patient records"><RefreshCw size={17}/></button>
    </div>
    {error && <div className="patients-error" role="alert">{error}</div>}
    <div className="patients-table-wrap">
      <table className="patients-table"><thead><tr><th>Patient</th><th>Patient number</th><th>Contact</th><th>Registered</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody>{loading ? <tr><td colSpan={6} className="patients-empty">Loading patient records...</td></tr> : patients.length === 0 ? <tr><td colSpan={6} className="patients-empty">No patient records found. {canCreate ? "Register the first patient to get started." : "Try a different search."}</td></tr> : patients.map(patient => <tr key={patient.id}>
        <td><button className="patient-name-button" onClick={() => void viewPatient(patient)}><span className="patient-avatar"><UserRound size={16}/></span><span><strong>{patient.firstName} {patient.lastName}</strong><small>{patient.gender.toLowerCase()}</small></span></button></td>
        <td><span className="patient-number">{patient.patientNo}</span></td>
        <td><span className="patient-contact">{patient.phone || patient.email || "â€”"}</span></td>
        <td>{new Date(patient.registeredAt).toLocaleDateString()}</td>
        <td><span className={`patient-status status-${patient.status.toLowerCase()}`}>{patient.status}</span></td>
        <td><div className="patient-actions"><button onClick={() => void viewPatient(patient)}>View</button>{canUpdate && <button onClick={() => openEdit(patient)} aria-label={`Edit ${patient.firstName}`}><Pencil size={15}/></button>}</div></td>
      </tr>)}</tbody></table>
    </div>
    <div className="patients-pagination"><span>{total ? `${(page - 1) * pageSize + 1}â€“${Math.min(page * pageSize, total)} of ${total} patients` : "0 patients"}</span><div><button disabled={page <= 1} onClick={() => setPage(p => p - 1)} aria-label="Previous page"><ChevronLeft size={17}/></button><span>Page {page} of {Math.max(1, Math.ceil(total / pageSize))}</span><button disabled={page >= Math.ceil(total / pageSize)} onClick={() => setPage(p => p + 1)} aria-label="Next page"><ChevronRight size={17}/></button></div></div>

    {formOpen && <div className="patient-modal-backdrop" role="presentation"><section className="patient-modal" role="dialog" aria-modal="true" aria-labelledby="patient-form-title"><header><div><p className="page-kicker">PATIENT REGISTRATION</p><h2 id="patient-form-title">{editing ? "Update patient" : "Register a patient"}</h2></div><button onClick={() => setFormOpen(false)} aria-label="Close form"><X size={20}/></button></header>
      <form onSubmit={savePatient}><div className="patient-form-grid">
        <label>First name<input required maxLength={80} value={form.firstName} onChange={e => setForm({...form, firstName:e.target.value})}/></label>
        <label>Last name<input required maxLength={80} value={form.lastName} onChange={e => setForm({...form, lastName:e.target.value})}/></label>
        <label>Date of birth<input type="date" max={new Date().toISOString().slice(0,10)} value={form.dateOfBirth} onChange={e => setForm({...form, dateOfBirth:e.target.value})}/></label>
        <label>Gender<select value={form.gender} onChange={e => setForm({...form, gender:e.target.value})}><option value="UNKNOWN">Not specified</option><option value="MALE">Male</option><option value="FEMALE">Female</option><option value="OTHER">Other</option></select></label>
        <label>Blood group<select value={form.bloodGroup ?? ""} onChange={e => setForm({...form, bloodGroup:e.target.value})}><option value="">Not recorded</option>{["A+","A-","B+","B-","AB+","AB-","O+","O-"].map(v=><option key={v}>{v}</option>)}</select></label>
        <label>Phone<input maxLength={30} value={form.phone || ""} onChange={e => setForm({...form, phone:e.target.value})}/></label>
        <label>Email<input type="email" maxLength={150} value={form.email || ""} onChange={e => setForm({...form, email:e.target.value})}/></label>
        <label>Emergency contact name<input maxLength={160} value={form.emergencyName || ""} onChange={e => setForm({...form, emergencyName:e.target.value})}/></label>
        <label>Emergency contact phone<input maxLength={30} value={form.emergencyPhone || ""} onChange={e => setForm({...form, emergencyPhone:e.target.value})}/></label>
        <label>Status<select value={form.status} onChange={e => setForm({...form, status:e.target.value as PatientForm["status"]})}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="DECEASED">Deceased</option></select></label>
        <label className="patient-form-wide">Address<textarea rows={2} maxLength={500} value={form.address || ""} onChange={e => setForm({...form, address:e.target.value})}/></label>
      </div><footer><button type="button" className="patient-secondary-button" onClick={() => setFormOpen(false)}>Cancel</button><button type="submit" className="patient-primary-button" disabled={saving}>{saving ? "Saving..." : editing ? "Save changes" : "Register patient"}</button></footer></form>
    </section></div>}

    {selected && <div className="patient-modal-backdrop" role="presentation"><section className="patient-modal patient-detail-modal" role="dialog" aria-modal="true" aria-labelledby="patient-detail-title"><header><div><p className="page-kicker">PATIENT PROFILE Â· {selected.patientNo}</p><h2 id="patient-detail-title">{selected.firstName} {selected.lastName}</h2></div><button onClick={() => setSelected(null)} aria-label="Close patient profile"><X size={20}/></button></header><div className="patient-detail-grid"><div><UserRound size={17}/><span>{selected.gender} Â· {selected.dateOfBirth ? new Date(selected.dateOfBirth).toLocaleDateString() : "Date of birth not recorded"}</span></div><div><Phone size={17}/><span>{selected.phone || "Phone not recorded"}</span></div><div><Mail size={17}/><span>{selected.email || "Email not recorded"}</span></div><div><CalendarDays size={17}/><span>Registered {new Date(selected.registeredAt).toLocaleDateString()}</span></div></div><div className="patient-detail-stats"><div><strong>{selected._count?.appointments || 0}</strong><span>Recent appointments</span></div><div><strong>{selected._count?.admissions || 0}</strong><span>Admissions</span></div><div><strong>{selected._count?.medicalRecords || 0}</strong><span>Medical records</span></div></div><p className="patient-detail-note">This profile displays the latest records returned by the system. Clinical history and document workflows will be expanded in their dedicated modules.</p>{canUpdate && <footer><button className="patient-primary-button" onClick={() => { setSelected(null); openEdit(selected); }}>Edit patient details</button></footer>}</section></div>}
  </section>;
}

