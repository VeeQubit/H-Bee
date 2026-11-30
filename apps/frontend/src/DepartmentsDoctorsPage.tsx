import { useCallback, useEffect, useState } from "react";
import axios from "axios";
import {
  Building2, Stethoscope, Plus, Search, RefreshCw,
  Pencil, X, Users, AlertCircle
} from "lucide-react";

const api = axios.create({ baseURL: import.meta.env.VITE_API_URL });

type Department = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  _count?: { employees: number; doctors: number };
};

type Doctor = {
  id: string;
  licenseNumber: string;
  specialization: string | null;
  consultationFee: string | number;
  departmentId: string | null;
  department: Department | null;
  employee: {
    id: string;
    employeeNo: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    status: string;
    hiredAt: string | null;
  };
};

type Props = {
  token: string;
  permissions: string[];
};

type DepartmentForm = {
  code: string;
  name: string;
  description: string;
};

type DoctorForm = {
  employeeNo: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  hiredAt: string;
  status: "ACTIVE" | "INACTIVE" | "ON_LEAVE";
  departmentId: string;
  licenseNumber: string;
  specialization: string;
  consultationFee: string;
};

const emptyDepartment: DepartmentForm = {
  code: "",
  name: "",
  description: "",
};

const emptyDoctor: DoctorForm = {
  employeeNo: "",
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  hiredAt: "",
  status: "ACTIVE",
  departmentId: "",
  licenseNumber: "",
  specialization: "",
  consultationFee: "0",
};

export default function DepartmentsDoctorsPage({ token, permissions }: Props) {
  const [tab, setTab] = useState<"departments" | "doctors">("departments");
  const [departments, setDepartments] = useState<Department[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [departmentModal, setDepartmentModal] = useState(false);
  const [doctorModal, setDoctorModal] = useState(false);
  const [editingDepartment, setEditingDepartment] = useState<Department | null>(null);
  const [editingDoctor, setEditingDoctor] = useState<Doctor | null>(null);
  const [departmentForm, setDepartmentForm] = useState<DepartmentForm>(emptyDepartment);
  const [doctorForm, setDoctorForm] = useState<DoctorForm>(emptyDoctor);

  const canManageDepartments = permissions.includes("departments.manage");
  const canManageDoctors = permissions.includes("doctors.manage");

  const headers = { Authorization: `Bearer ${token}` };

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const requests: Promise<any>[] = [
        api.get("/departments", { headers }),
      ];

      if (permissions.includes("doctors.read")) {
        requests.push(api.get("/doctors", { headers }));
      }

      const results = await Promise.all(requests);
      setDepartments(results[0].data.data ?? []);
      setDoctors(results[1]?.data.data ?? []);
    } catch (err: any) {
      setError(err.response?.data?.message || "Unable to load department and doctor records.");
    } finally {
      setLoading(false);
    }
  }, [token, permissions]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openNewDepartment = () => {
    setEditingDepartment(null);
    setDepartmentForm(emptyDepartment);
    setError("");
    setDepartmentModal(true);
  };

  const openEditDepartment = (department: Department) => {
    setEditingDepartment(department);
    setDepartmentForm({
      code: department.code,
      name: department.name,
      description: department.description || "",
    });
    setError("");
    setDepartmentModal(true);
  };

  const saveDepartment = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");

    try {
      const payload = {
        code: departmentForm.code.trim(),
        name: departmentForm.name.trim(),
        description: departmentForm.description.trim() || null,
      };

      if (editingDepartment) {
        await api.patch(`/departments/${editingDepartment.id}`, payload, { headers });
        setNotice("Department updated successfully.");
      } else {
        await api.post("/departments", payload, { headers });
        setNotice("Department created successfully.");
      }

      setDepartmentModal(false);
      await loadData();
    } catch (err: any) {
      setError(err.response?.data?.message || "Unable to save department.");
    } finally {
      setSaving(false);
    }
  };

  const openNewDoctor = () => {
    setEditingDoctor(null);
    setDoctorForm(emptyDoctor);
    setError("");
    setDoctorModal(true);
  };

  const openEditDoctor = (doctor: Doctor) => {
    setEditingDoctor(doctor);
    setDoctorForm({
      employeeNo: doctor.employee.employeeNo,
      firstName: doctor.employee.firstName,
      lastName: doctor.employee.lastName,
      email: doctor.employee.email || "",
      phone: doctor.employee.phone || "",
      hiredAt: doctor.employee.hiredAt ? doctor.employee.hiredAt.slice(0, 10) : "",
      status: (doctor.employee.status as DoctorForm["status"]) || "ACTIVE",
      departmentId: doctor.departmentId || "",
      licenseNumber: doctor.licenseNumber,
      specialization: doctor.specialization || "",
      consultationFee: String(doctor.consultationFee ?? 0),
    });
    setError("");
    setDoctorModal(true);
  };

  const saveDoctor = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");

    try {
      const payload = {
        ...doctorForm,
        email: doctorForm.email.trim() || null,
        phone: doctorForm.phone.trim() || null,
        hiredAt: doctorForm.hiredAt || null,
        departmentId: doctorForm.departmentId || null,
        specialization: doctorForm.specialization.trim() || null,
        consultationFee: Number(doctorForm.consultationFee),
      };

      if (editingDoctor) {
        await api.patch(`/doctors/${editingDoctor.id}`, payload, { headers });
        setNotice("Doctor details updated successfully.");
      } else {
        await api.post("/doctors", payload, { headers });
        setNotice("Doctor registered successfully.");
      }

      setDoctorModal(false);
      await loadData();
    } catch (err: any) {
      setError(err.response?.data?.message || "Unable to save doctor details.");
    } finally {
      setSaving(false);
    }
  };

  const filteredDepartments = departments.filter((department) =>
    `${department.code} ${department.name} ${department.description || ""}`
      .toLowerCase().includes(search.toLowerCase())
  );

  const filteredDoctors = doctors.filter((doctor) =>
    `${doctor.employee.firstName} ${doctor.employee.lastName} ${doctor.employee.employeeNo} ${doctor.licenseNumber} ${doctor.specialization || ""} ${doctor.department?.name || ""}`
      .toLowerCase().includes(search.toLowerCase())
  );

  const updateDoctorField = <K extends keyof DoctorForm>(key: K, value: DoctorForm[K]) => {
    setDoctorForm((current) => ({ ...current, [key]: value }));
  };

  return (
    <section className="patients-workspace">
      <div className="patients-toolbar">
        <div>
          <p className="page-kicker">HOSPITAL DIRECTORY</p>
          <h2>Departments & doctors</h2>
          <p>Manage hospital departments and their medical professionals.</p>
        </div>
        {tab === "departments" && canManageDepartments ? (
          <button className="patient-primary-button" onClick={openNewDepartment}>
            <Plus size={17} /> Add department
          </button>
        ) : tab === "doctors" && canManageDoctors ? (
          <button className="patient-primary-button" onClick={openNewDoctor}>
            <Plus size={17} /> Register doctor
          </button>
        ) : null}
      </div>

      <div className="patients-controls" style={{ justifyContent: "space-between" }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            className="patient-icon-button"
            onClick={() => { setTab("departments"); setSearch(""); setError(""); }}
            style={{ width: "auto", padding: "0 15px", gap: 8, display: "inline-flex", alignItems: "center", background: tab === "departments" ? "#e8eff8" : "#fff" }}
          >
            <Building2 size={16} /> Departments
          </button>
          {permissions.includes("doctors.read") && (
            <button
              className="patient-icon-button"
              onClick={() => { setTab("doctors"); setSearch(""); setError(""); }}
              style={{ width: "auto", padding: "0 15px", gap: 8, display: "inline-flex", alignItems: "center", background: tab === "doctors" ? "#e8eff8" : "#fff" }}
            >
              <Stethoscope size={16} /> Doctors
            </button>
          )}
        </div>

        <button className="patient-icon-button" onClick={() => void loadData()} aria-label="Refresh records">
          <RefreshCw size={17} />
        </button>
      </div>

      <div className="patients-controls">
        <div className="patient-search">
          <Search size={17} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={tab === "departments" ? "Search departments..." : "Search doctors, license or department..."}
          />
        </div>
      </div>

      {error && <div className="patients-error" role="alert"><AlertCircle size={16} /> {error}</div>}
      {notice && <div className="patients-success" role="status">{notice}</div>}

      <div className="patients-table-wrap">
        {tab === "departments" ? (
          <table className="patients-table">
            <thead>
              <tr><th>Department</th><th>Code</th><th>Description</th><th>Doctors</th><th>Employees</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={6} className="patients-empty">Loading departments...</td></tr>
              ) : filteredDepartments.length === 0 ? (
                <tr><td colSpan={6} className="patients-empty">No departments found.</td></tr>
              ) : filteredDepartments.map((department) => (
                <tr key={department.id}>
                  <td><strong>{department.name}</strong></td>
                  <td><span className="patient-number">{department.code}</span></td>
                  <td>{department.description || "—"}</td>
                  <td>{department._count?.doctors ?? 0}</td>
                  <td>{department._count?.employees ?? 0}</td>
                  <td>
                    {canManageDepartments && (
                      <div className="patient-actions">
                        <button onClick={() => openEditDepartment(department)} aria-label={`Edit ${department.name}`}>
                          <Pencil size={15} />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="patients-table">
            <thead>
              <tr><th>Doctor</th><th>Employee no.</th><th>Department</th><th>Specialization</th><th>License</th><th>Fee</th><th>Status</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={8} className="patients-empty">Loading doctors...</td></tr>
              ) : filteredDoctors.length === 0 ? (
                <tr><td colSpan={8} className="patients-empty">No doctors found.</td></tr>
              ) : filteredDoctors.map((doctor) => (
                <tr key={doctor.id}>
                  <td><strong>Dr. {doctor.employee.firstName} {doctor.employee.lastName}</strong></td>
                  <td><span className="patient-number">{doctor.employee.employeeNo}</span></td>
                  <td>{doctor.department?.name || "Unassigned"}</td>
                  <td>{doctor.specialization || "—"}</td>
                  <td>{doctor.licenseNumber}</td>
                  <td>{Number(doctor.consultationFee).toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                  <td><span className={`patient-status status-${doctor.employee.status.toLowerCase()}`}>{doctor.employee.status.replace("_", " ")}</span></td>
                  <td>
                    {canManageDoctors && (
                      <div className="patient-actions">
                        <button onClick={() => openEditDoctor(doctor)} aria-label={`Edit Dr. ${doctor.employee.firstName}`}>
                          <Pencil size={15} />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="patients-pagination">
        <span>
          {tab === "departments"
            ? `${filteredDepartments.length} departments`
            : `${filteredDoctors.length} doctors`}
        </span>
        <span><Users size={15} /> Hospital directory</span>
      </div>

      {departmentModal && (
        <div className="patient-modal-backdrop" role="presentation">
          <section className="patient-modal" role="dialog" aria-modal="true" aria-labelledby="department-form-title">
            <header>
              <div>
                <p className="page-kicker">DEPARTMENT MANAGEMENT</p>
                <h2 id="department-form-title">{editingDepartment ? "Edit department" : "Add department"}</h2>
              </div>
              <button type="button" onClick={() => setDepartmentModal(false)} aria-label="Close"><X size={20} /></button>
            </header>
            <form onSubmit={saveDepartment}>
              <div className="patient-form-grid">
                <label>Department code
                  <input required minLength={2} maxLength={20} value={departmentForm.code}
                    onChange={(e) => setDepartmentForm({ ...departmentForm, code: e.target.value })} />
                </label>
                <label>Department name
                  <input required minLength={2} maxLength={100} value={departmentForm.name}
                    onChange={(e) => setDepartmentForm({ ...departmentForm, name: e.target.value })} />
                </label>
                <label className="patient-form-full">Description
                  <textarea rows={3} maxLength={500} value={departmentForm.description}
                    onChange={(e) => setDepartmentForm({ ...departmentForm, description: e.target.value })} />
                </label>
              </div>
              {error && <div className="patients-error">{error}</div>}
              <footer>
                <button type="button" className="patient-secondary-button" onClick={() => setDepartmentModal(false)}>Cancel</button>
                <button type="submit" className="patient-primary-button" disabled={saving}>{saving ? "Saving..." : editingDepartment ? "Save changes" : "Create department"}</button>
              </footer>
            </form>
          </section>
        </div>
      )}

      {doctorModal && (
        <div className="patient-modal-backdrop" role="presentation">
          <section className="patient-modal" role="dialog" aria-modal="true" aria-labelledby="doctor-form-title">
            <header>
              <div>
                <p className="page-kicker">DOCTOR REGISTRATION</p>
                <h2 id="doctor-form-title">{editingDoctor ? "Edit doctor" : "Register doctor"}</h2>
              </div>
              <button type="button" onClick={() => setDoctorModal(false)} aria-label="Close"><X size={20} /></button>
            </header>
            <form onSubmit={saveDoctor}>
              <div className="patient-form-grid">
                <label>Employee number
                  <input required minLength={2} maxLength={30} value={doctorForm.employeeNo}
                    onChange={(e) => updateDoctorField("employeeNo", e.target.value)} />
                </label>
                <label>Medical license number
                  <input required minLength={2} maxLength={60} value={doctorForm.licenseNumber}
                    onChange={(e) => updateDoctorField("licenseNumber", e.target.value)} />
                </label>
                <label>First name
                  <input required maxLength={80} value={doctorForm.firstName}
                    onChange={(e) => updateDoctorField("firstName", e.target.value)} />
                </label>
                <label>Last name
                  <input required maxLength={80} value={doctorForm.lastName}
                    onChange={(e) => updateDoctorField("lastName", e.target.value)} />
                </label>
                <label>Email
                  <input type="email" maxLength={150} value={doctorForm.email}
                    onChange={(e) => updateDoctorField("email", e.target.value)} />
                </label>
                <label>Phone
                  <input maxLength={30} value={doctorForm.phone}
                    onChange={(e) => updateDoctorField("phone", e.target.value)} />
                </label>
                <label>Department
                  <select value={doctorForm.departmentId}
                    onChange={(e) => updateDoctorField("departmentId", e.target.value)}>
                    <option value="">Unassigned</option>
                    {departments.map((department) => (
                      <option key={department.id} value={department.id}>{department.name}</option>
                    ))}
                  </select>
                </label>
                <label>Specialization
                  <input maxLength={120} value={doctorForm.specialization}
                    onChange={(e) => updateDoctorField("specialization", e.target.value)} />
                </label>
                <label>Consultation fee
                  <input type="number" min="0" max="999999999" step="0.01" required value={doctorForm.consultationFee}
                    onChange={(e) => updateDoctorField("consultationFee", e.target.value)} />
                </label>
                <label>Hire date
                  <input type="date" value={doctorForm.hiredAt}
                    onChange={(e) => updateDoctorField("hiredAt", e.target.value)} />
                </label>
                <label>Status
                  <select value={doctorForm.status}
                    onChange={(e) => updateDoctorField("status", e.target.value as DoctorForm["status"])}>
                    <option value="ACTIVE">Active</option>
                    <option value="INACTIVE">Inactive</option>
                    <option value="ON_LEAVE">On leave</option>
                  </select>
                </label>
              </div>
              {error && <div className="patients-error">{error}</div>}
              <footer>
                <button type="button" className="patient-secondary-button" onClick={() => setDoctorModal(false)}>Cancel</button>
                <button type="submit" className="patient-primary-button" disabled={saving}>{saving ? "Saving..." : editingDoctor ? "Save changes" : "Register doctor"}</button>
              </footer>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}
