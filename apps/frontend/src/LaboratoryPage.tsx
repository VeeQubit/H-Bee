
import { useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";
import {
    Plus,
    RefreshCw,
    Search,
    FlaskConical,
    X,
    CheckCircle2,
    ClipboardList,
    Save,
} from "lucide-react";

const api = axios.create({ baseURL: import.meta.env.VITE_API_URL });

type Patient = {
    id: string;
    patientNo: string;
    firstName: string;
    lastName: string;
};

type LabTest = {
    id: string;
    code: string;
    name: string;
    description?: string | null;
    price: number | string;
    unit?: string | null;
    isActive: boolean;
};

type LabOrderItem = {
    id: string;
    status: string;
    sampleCollectedAt?: string | null;
    resultValue?: string | null;
    resultUnit?: string | null;
    referenceRange?: string | null;
    resultNotes?: string | null;
    resultEnteredAt?: string | null;
    labTest: LabTest;
    resultEnteredBy?: { id: string; username: string } | null;
};

type LabOrder = {
    id: string;
    status: string;
    requestedAt: string;
    patient: Patient;
    requestedBy: {
        employee?: { firstName: string; lastName: string };
    };
    medicalRecord?: { id: string; diagnosis: string } | null;
    items: LabOrderItem[];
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

function statusClass(status: string) {
    return `laboratory-status laboratory-status-${status.toLowerCase()}`;
}

export default function LaboratoryPage({
    token,
    permissions,
    roles,
}: {
    token: string;
    permissions: string[];
    roles: Array<string | { code?: string; name?: string }>;
}) {
    const [orders, setOrders] = useState<LabOrder[]>([]);
    const [tests, setTests] = useState<LabTest[]>([]);
    const [patients, setPatients] = useState<Patient[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [success, setSuccess] = useState("");
    const [search, setSearch] = useState("");
    const [activeTab, setActiveTab] = useState<"orders" | "tests">("orders");

    const [requestOpen, setRequestOpen] = useState(false);
    const [testFormOpen, setTestFormOpen] = useState(false);
    const [resultItem, setResultItem] = useState<{
        orderId: string;
        item: LabOrderItem;
    } | null>(null);

    const [patientId, setPatientId] = useState("");
    const [selectedTests, setSelectedTests] = useState<string[]>([]);

    const [testForm, setTestForm] = useState({
        code: "",
        name: "",
        description: "",
        price: "0",
        unit: "",
    });

    const [resultForm, setResultForm] = useState({
        resultValue: "",
        resultUnit: "",
        referenceRange: "",
        resultNotes: "",
    });

    const roleCodes = roles.map((role) => {
        const value =
            typeof role === "string"
                ? role
                : role.code ?? role.name ?? "";

        return value.trim().toUpperCase().replace(/[\s-]+/g, "_");
    });

    const isDoctor = roleCodes.includes("DOCTOR");

    const canRead = permissions.some((permission) =>
        ["laboratory.read", "laboratory.manage"].includes(permission)
    );

    const canCreateOrder =
        isDoctor && permissions.includes("laboratory.create");

    const canManageTests = permissions.includes("laboratory.manage");

    const canCollect = permissions.some((permission) =>
        ["laboratory.update", "laboratory.manage"].includes(permission)
    );

    const canEnterResults = permissions.some((permission) =>
        ["laboratory.results.enter", "laboratory.manage"].includes(permission)
    );

    const headers = useMemo(
        () => ({ Authorization: `Bearer ${token}` }),
        [token]
    );

    const loadData = useCallback(async () => {
        setLoading(true);
        setError("");

        try {
            const [orderResponse, testResponse] = await Promise.all([
                api.get("/laboratory/orders", { headers }),
                api.get("/laboratory/tests", { headers }),
            ]);

            setOrders(asArray<LabOrder>(unwrap(orderResponse)));
            setTests(asArray<LabTest>(unwrap(testResponse)));

            if (isDoctor) {
                const patientResponse = await api.get(
                    "/patients?page=1&pageSize=200&status=ACTIVE",
                    { headers }
                );

                setPatients(asArray<Patient>(unwrap(patientResponse)));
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

    const filteredOrders = useMemo(() => {
        const term = search.trim().toLowerCase();

        if (!term) return orders;

        return orders.filter((order) => {
            const patientName =
                `${order.patient?.firstName ?? ""} ${order.patient?.lastName ?? ""}`;

            const doctorName =
                `${order.requestedBy?.employee?.firstName ?? ""} ${order.requestedBy?.employee?.lastName ?? ""}`;

            return (
                (order.patient?.patientNo ?? "").toLowerCase().includes(term) ||
                patientName.toLowerCase().includes(term) ||
                doctorName.toLowerCase().includes(term) ||
                order.items.some((item) =>
                    item.labTest?.name.toLowerCase().includes(term)
                )
            );
        });
    }, [orders, search]);

    async function submitOrder(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();

        if (saving || !patientId || selectedTests.length === 0) return;

        setSaving(true);
        setError("");
        setSuccess("");

        try {
            await api.post(
                "/laboratory/orders",
                {
                    patientId,
                    testIds: selectedTests,
                },
                { headers }
            );

            setSuccess("Laboratory order created successfully.");
            setRequestOpen(false);
            setPatientId("");
            setSelectedTests([]);
            await loadData();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    async function submitTest(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();

        if (saving) return;

        setSaving(true);
        setError("");
        setSuccess("");

        try {
            await api.post(
                "/laboratory/tests",
                {
                    code: testForm.code.trim(),
                    name: testForm.name.trim(),
                    description: testForm.description.trim() || null,
                    price: Number(testForm.price),
                    unit: testForm.unit.trim() || null,
                },
                { headers }
            );

            setSuccess("Laboratory test added successfully.");
            setTestFormOpen(false);
            setTestForm({
                code: "",
                name: "",
                description: "",
                price: "0",
                unit: "",
            });
            await loadData();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    async function toggleTest(test: LabTest) {
        setError("");
        setSuccess("");

        try {
            await api.patch(
                `/laboratory/tests/${test.id}`,
                { isActive: !test.isActive },
                { headers }
            );

            setSuccess(
                `${test.name} ${test.isActive ? "deactivated" : "activated"} successfully.`
            );

            await loadData();
        } catch (err) {
            setError(errorMessage(err));
        }
    }

    async function collectSample(orderId: string, itemId: string) {
        setError("");
        setSuccess("");

        try {
            await api.patch(
                `/laboratory/orders/${orderId}/items/${itemId}/collect`,
                {},
                { headers }
            );

            setSuccess("Sample collection recorded successfully.");
            await loadData();
        } catch (err) {
            setError(errorMessage(err));
        }
    }

    function openResult(orderId: string, item: LabOrderItem) {
        setResultItem({ orderId, item });
        setResultForm({
            resultValue: item.resultValue ?? "",
            resultUnit: item.resultUnit ?? item.labTest.unit ?? "",
            referenceRange: item.referenceRange ?? "",
            resultNotes: item.resultNotes ?? "",
        });
        setError("");
    }

    async function submitResult(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();

        if (!resultItem || saving) return;

        setSaving(true);
        setError("");
        setSuccess("");

        try {
            await api.patch(
                `/laboratory/orders/${resultItem.orderId}/items/${resultItem.item.id}/result`,
                {
                    resultValue: resultForm.resultValue.trim(),
                    resultUnit: resultForm.resultUnit.trim() || null,
                    referenceRange: resultForm.referenceRange.trim() || null,
                    resultNotes: resultForm.resultNotes.trim() || null,
                },
                { headers }
            );

            setSuccess("Laboratory result saved successfully.");
            setResultItem(null);
            await loadData();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    const totalTests = orders.reduce(
        (total, order) => total + order.items.length,
        0
    );

    const completedOrders = orders.filter(
        (order) => order.status === "COMPLETED"
    ).length;

    const pendingOrders = orders.filter(
        (order) => order.status !== "COMPLETED" && order.status !== "CANCELLED"
    ).length;

    if (!canRead) {
        return (
            <section className="medical-records-page">
                <div className="medical-records-alert error">
                    You do not have permission to view laboratory information.
                </div>
            </section>
        );
    }

    return (
        <section className="medical-records-page laboratory-page">
            <div className="medical-records-toolbar">
                <div>
                    <p className="medical-records-eyebrow">CLINICAL OPERATIONS</p>
                    <h2>Laboratory Management</h2>
                    <p className="medical-records-subtitle">
                        Manage test requests, sample collection and laboratory results.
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

                    {canCreateOrder && (
                        <button
                            className="medical-records-primary-btn"
                            onClick={() => {
                                setError("");
                                setRequestOpen(true);
                            }}
                        >
                            <Plus size={17} /> Request tests
                        </button>
                    )}
                </div>
            </div>

            {error && <div className="medical-records-alert error">{error}</div>}
            {success && <div className="medical-records-alert success">{success}</div>}

            <div className="medical-records-summary">
                <div className="medical-records-stat">
                    <span>Total orders</span>
                    <strong>{orders.length}</strong>
                </div>
                <div className="medical-records-stat">
                    <span>Pending orders</span>
                    <strong>{pendingOrders}</strong>
                </div>
                <div className="medical-records-stat">
                    <span>Completed orders</span>
                    <strong>{completedOrders}</strong>
                </div>
                <div className="medical-records-stat">
                    <span>Total test items</span>
                    <strong>{totalTests}</strong>
                </div>
            </div>

            <div className="laboratory-tabs">
                <button
                    className={activeTab === "orders" ? "active" : ""}
                    onClick={() => setActiveTab("orders")}
                >
                    <ClipboardList size={16} /> Test orders
                </button>

                <button
                    className={activeTab === "tests" ? "active" : ""}
                    onClick={() => setActiveTab("tests")}
                >
                    <FlaskConical size={16} /> Test catalogue
                </button>
            </div>

            {activeTab === "orders" ? (
                <>
                    <div className="medical-records-controls">
                        <div className="medical-records-search">
                            <Search size={17} />
                            <input
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                                placeholder="Search patient, doctor or test..."
                            />
                        </div>
                    </div>

                    <div className="laboratory-orders">
                        {loading ? (
                            <div className="medical-records-empty">
                                Loading laboratory orders...
                            </div>
                        ) : filteredOrders.length === 0 ? (
                            <div className="medical-records-empty">
                                <FlaskConical size={26} />
                                <strong>No laboratory orders found</strong>
                                <span>New test requests will appear here.</span>
                            </div>
                        ) : (
                            filteredOrders.map((order) => (
                                <article className="laboratory-order-card" key={order.id}>
                                    <div className="laboratory-order-heading">
                                        <div>
                                            <p className="medical-records-eyebrow">
                                                LAB ORDER · {order.id.slice(0, 8).toUpperCase()}
                                            </p>
                                            <h3>
                                                {order.patient?.firstName} {order.patient?.lastName}
                                            </h3>
                                            <span>
                                                Patient No: {order.patient?.patientNo}
                                            </span>
                                        </div>

                                        <span className={statusClass(order.status)}>
                                            {order.status.replaceAll("_", " ")}
                                        </span>
                                    </div>

                                    <div className="laboratory-order-meta">
                                        <span>
                                            Requested by: Dr.{" "}
                                            {order.requestedBy?.employee?.firstName ?? "—"}{" "}
                                            {order.requestedBy?.employee?.lastName ?? ""}
                                        </span>
                                        <span>
                                            Requested: {new Date(order.requestedAt).toLocaleString()}
                                        </span>
                                        {order.medicalRecord && (
                                            <span>
                                                Diagnosis: {order.medicalRecord.diagnosis}
                                            </span>
                                        )}
                                    </div>

                                    <div className="laboratory-items">
                                        {order.items.map((item) => (
                                            <div className="laboratory-item" key={item.id}>
                                                <div className="laboratory-item-main">
                                                    <strong>{item.labTest.name}</strong>
                                                    <small>
                                                        {item.labTest.code}
                                                        {item.labTest.unit ? ` · ${item.labTest.unit}` : ""}
                                                    </small>

                                                    <span className={statusClass(item.status)}>
                                                        {item.status.replaceAll("_", " ")}
                                                    </span>
                                                </div>

                                                {item.status === "COMPLETED" ? (
                                                    <div className="laboratory-result-preview">
                                                        <strong>
                                                            Result: {item.resultValue}
                                                            {item.resultUnit ? ` ${item.resultUnit}` : ""}
                                                        </strong>
                                                        {item.referenceRange && (
                                                            <small>Reference: {item.referenceRange}</small>
                                                        )}
                                                        {item.resultNotes && <small>{item.resultNotes}</small>}
                                                        {item.resultEnteredAt && (
                                                            <small>
                                                                Entered: {new Date(item.resultEnteredAt).toLocaleString()}
                                                            </small>
                                                        )}
                                                    </div>
                                                ) : (
                                                    <div className="laboratory-item-actions">
                                                        {canCollect && item.status === "REQUESTED" && (
                                                            <button
                                                                className="medical-records-secondary-btn"
                                                                onClick={() =>
                                                                    void collectSample(order.id, item.id)
                                                                }
                                                            >
                                                                <CheckCircle2 size={15} /> Collect sample
                                                            </button>
                                                        )}

                                                        {canEnterResults &&
                                                            (item.status === "SAMPLE_COLLECTED" ||
                                                                item.status === "PROCESSING") && (
                                                                <button
                                                                    className="medical-records-primary-btn"
                                                                    onClick={() => openResult(order.id, item)}
                                                                >
                                                                    <Save size={15} /> Enter result
                                                                </button>
                                                            )}
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                </article>
                            ))
                        )}
                    </div>
                </>
            ) : (
                <>
                    <div className="laboratory-catalogue-heading">
                        <div>
                            <h3>Available laboratory tests</h3>
                            <p className="medical-records-subtitle">
                                {tests.filter((test) => test.isActive).length} active tests
                            </p>
                        </div>

                        {canManageTests && (
                            <button
                                className="medical-records-primary-btn"
                                onClick={() => {
                                    setError("");
                                    setTestFormOpen(true);
                                }}
                            >
                                <Plus size={16} /> Add test
                            </button>
                        )}
                    </div>

                    <div className="medical-records-table-wrap">
                        <table className="medical-records-table">
                            <thead>
                                <tr>
                                    <th>Test code</th>
                                    <th>Test name</th>
                                    <th>Description</th>
                                    <th>Price</th>
                                    <th>Status</th>
                                    {canManageTests && <th>Action</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {loading ? (
                                    <tr>
                                        <td colSpan={canManageTests ? 6 : 5} className="medical-records-empty">
                                            Loading test catalogue...
                                        </td>
                                    </tr>
                                ) : tests.length === 0 ? (
                                    <tr>
                                        <td colSpan={canManageTests ? 6 : 5} className="medical-records-empty">
                                            No laboratory tests have been configured.
                                        </td>
                                    </tr>
                                ) : (
                                    tests.map((test) => (
                                        <tr key={test.id}>
                                            <td><strong>{test.code}</strong></td>
                                            <td>{test.name}</td>
                                            <td>{test.description || "—"}</td>
                                            <td>
                                                {Number(test.price).toLocaleString(undefined, {
                                                    minimumFractionDigits: 2,
                                                    maximumFractionDigits: 2,
                                                })}
                                            </td>
                                            <td>
                                                <span className={statusClass(test.isActive ? "ACTIVE" : "INACTIVE")}>
                                                    {test.isActive ? "ACTIVE" : "INACTIVE"}
                                                </span>
                                            </td>
                                            {canManageTests && (
                                                <td>
                                                    <button
                                                        className="medical-records-secondary-btn"
                                                        onClick={() => void toggleTest(test)}
                                                    >
                                                        {test.isActive ? "Deactivate" : "Activate"}
                                                    </button>
                                                </td>
                                            )}
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </>
            )}

            {requestOpen && (
                <div className="medical-records-overlay">
                    <section className="medical-records-modal">
                        <div className="medical-records-modal-heading">
                            <div>
                                <p className="medical-records-eyebrow">CLINICAL REQUEST</p>
                                <h3>Request laboratory tests</h3>
                            </div>
                            <button
                                className="medical-records-close"
                                onClick={() => setRequestOpen(false)}
                                aria-label="Close"
                            >
                                <X size={19} />
                            </button>
                        </div>

                        <form onSubmit={submitOrder}>
                            <div className="medical-records-form-grid">
                                <label className="medical-records-form-wide">
                                    Patient *
                                    <select
                                        required
                                        value={patientId}
                                        onChange={(event) => setPatientId(event.target.value)}
                                    >
                                        <option value="">Select patient</option>
                                        {patients.map((patient) => (
                                            <option key={patient.id} value={patient.id}>
                                                {patient.patientNo} — {patient.firstName} {patient.lastName}
                                            </option>
                                        ))}
                                    </select>
                                </label>

                                <div className="medical-records-form-wide">
                                    <strong>Select tests *</strong>
                                    <div className="laboratory-test-selection">
                                        {tests.filter((test) => test.isActive).map((test) => (
                                            <label key={test.id} className="laboratory-test-option">
                                                <input
                                                    type="checkbox"
                                                    checked={selectedTests.includes(test.id)}
                                                    onChange={(event) => {
                                                        setSelectedTests((current) =>
                                                            event.target.checked
                                                                ? [...current, test.id]
                                                                : current.filter((id) => id !== test.id)
                                                        );
                                                    }}
                                                />
                                                <span>
                                                    <strong>{test.name}</strong>
                                                    <small>
                                                        {test.code} · {Number(test.price).toFixed(2)}
                                                    </small>
                                                </span>
                                            </label>
                                        ))}
                                        {tests.every((test) => !test.isActive) && (
                                            <p>No active tests are available.</p>
                                        )}
                                    </div>
                                </div>
                            </div>

                            <div className="medical-records-modal-footer">
                                <button
                                    type="button"
                                    className="medical-records-secondary-btn"
                                    onClick={() => setRequestOpen(false)}
                                    disabled={saving}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="medical-records-primary-btn"
                                    disabled={saving || !patientId || selectedTests.length === 0}
                                >
                                    {saving ? "Submitting..." : "Submit request"}
                                </button>
                            </div>
                        </form>
                    </section>
                </div>
            )}

            {testFormOpen && (
                <div className="medical-records-overlay">
                    <section className="medical-records-modal">
                        <div className="medical-records-modal-heading">
                            <div>
                                <p className="medical-records-eyebrow">TEST CATALOGUE</p>
                                <h3>Add laboratory test</h3>
                            </div>
                            <button
                                className="medical-records-close"
                                onClick={() => setTestFormOpen(false)}
                                aria-label="Close"
                            >
                                <X size={19} />
                            </button>
                        </div>

                        <form onSubmit={submitTest}>
                            <div className="medical-records-form-grid">
                                <label>
                                    Test code *
                                    <input
                                        required
                                        maxLength={30}
                                        value={testForm.code}
                                        onChange={(event) =>
                                            setTestForm({ ...testForm, code: event.target.value })
                                        }
                                    />
                                </label>

                                <label>
                                    Test name *
                                    <input
                                        required
                                        maxLength={120}
                                        value={testForm.name}
                                        onChange={(event) =>
                                            setTestForm({ ...testForm, name: event.target.value })
                                        }
                                    />
                                </label>

                                <label>
                                    Price *
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        required
                                        value={testForm.price}
                                        onChange={(event) =>
                                            setTestForm({ ...testForm, price: event.target.value })
                                        }
                                    />
                                </label>

                                <label>
                                    Unit
                                    <input
                                        maxLength={30}
                                        value={testForm.unit}
                                        onChange={(event) =>
                                            setTestForm({ ...testForm, unit: event.target.value })
                                        }
                                    />
                                </label>

                                <label className="medical-records-form-wide">
                                    Description
                                    <textarea
                                        rows={3}
                                        maxLength={500}
                                        value={testForm.description}
                                        onChange={(event) =>
                                            setTestForm({ ...testForm, description: event.target.value })
                                        }
                                    />
                                </label>
                            </div>

                            <div className="medical-records-modal-footer">
                                <button
                                    type="button"
                                    className="medical-records-secondary-btn"
                                    onClick={() => setTestFormOpen(false)}
                                    disabled={saving}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="medical-records-primary-btn"
                                    disabled={saving}
                                >
                                    {saving ? "Saving..." : "Add test"}
                                </button>
                            </div>
                        </form>
                    </section>
                </div>
            )}

            {resultItem && (
                <div className="medical-records-overlay">
                    <section className="medical-records-modal">
                        <div className="medical-records-modal-heading">
                            <div>
                                <p className="medical-records-eyebrow">LABORATORY RESULTS</p>
                                <h3>{resultItem.item.labTest.name}</h3>
                            </div>
                            <button
                                className="medical-records-close"
                                onClick={() => setResultItem(null)}
                                aria-label="Close"
                            >
                                <X size={19} />
                            </button>
                        </div>

                        <form onSubmit={submitResult}>
                            <div className="medical-records-form-grid">
                                <label className="medical-records-form-wide">
                                    Result value *
                                    <input
                                        required
                                        maxLength={500}
                                        value={resultForm.resultValue}
                                        onChange={(event) =>
                                            setResultForm({ ...resultForm, resultValue: event.target.value })
                                        }
                                        placeholder="Enter measured result"
                                    />
                                </label>

                                <label>
                                    Result unit
                                    <input
                                        maxLength={50}
                                        value={resultForm.resultUnit}
                                        onChange={(event) =>
                                            setResultForm({ ...resultForm, resultUnit: event.target.value })
                                        }
                                    />
                                </label>

                                <label>
                                    Reference range
                                    <input
                                        maxLength={100}
                                        value={resultForm.referenceRange}
                                        onChange={(event) =>
                                            setResultForm({ ...resultForm, referenceRange: event.target.value })
                                        }
                                        placeholder="e.g. 4.0–10.0"
                                    />
                                </label>

                                <label className="medical-records-form-wide">
                                    Result notes
                                    <textarea
                                        rows={3}
                                        maxLength={1000}
                                        value={resultForm.resultNotes}
                                        onChange={(event) =>
                                            setResultForm({ ...resultForm, resultNotes: event.target.value })
                                        }
                                    />
                                </label>
                            </div>

                            <div className="medical-records-modal-footer">
                                <button
                                    type="button"
                                    className="medical-records-secondary-btn"
                                    onClick={() => setResultItem(null)}
                                    disabled={saving}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="medical-records-primary-btn"
                                    disabled={saving}
                                >
                                    {saving ? "Saving..." : "Save result"}
                                </button>
                            </div>
                        </form>
                    </section>
                </div>
            )}
        </section>
    );
}
