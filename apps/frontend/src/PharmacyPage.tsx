
import { useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";
import {
    AlertTriangle,
    ClipboardList,
    Package,
    Plus,
    RefreshCw,
    Search,
    ShoppingCart,
    X,
} from "lucide-react";

const api = axios.create({
    baseURL: import.meta.env.VITE_API_URL,
});

type Medicine = {
    id: string;
    code: string;
    name: string;
    genericName?: string | null;
    unit: string;
    reorderLevel: number;
    isActive: boolean;
    totalStock?: number;
    lowStock?: boolean;
    expiredBatchCount?: number;
};

type MedicineBatch = {
    id: string;
    batchNumber: string;
    expiryDate: string;
    quantityReceived: number;
    quantityAvailable: number;
    purchasePrice: number | string;
    sellingPrice: number | string;
    receivedAt: string;
    medicine: Medicine;
};

type PrescriptionItem = {
    id: string;
    medicineId: string;
    dosage: string;
    frequency: string;
    duration?: string | null;
    quantity: number;
    dispensedQuantity: number;
    instructions?: string | null;
    medicine: Medicine;
};

type Prescription = {
    id: string;
    status: string;
    issuedAt: string;
    patient: {
        id: string;
        patientNo?: string;
        firstName: string;
        lastName: string;
    };
    doctor: {
        id: string;
        employee?: {
            firstName?: string;
            lastName?: string;
        };
    };
    items: PrescriptionItem[];
};

type InventorySummary = {
    totalBatches: number;
    expiredBatches: number;
    expiringWithin30Days: number;
};

type Tab = "medicines" | "inventory" | "prescriptions";

function unwrap<T>(response: any): T {
    return response?.data?.data ?? response?.data;
}

function errorMessage(error: any) {
    return (
        error?.response?.data?.message ??
        error?.message ??
        "Something went wrong. Please try again."
    );
}

function formatDate(value: string) {
    return new Date(value).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
    });
}

function statusClass(status: string) {
    return `laboratory-status laboratory-status-${status.toLowerCase()}`;
}

export default function PharmacyPage({
    token,
    permissions,
}: {
    token: string;
    permissions: string[];
}) {
    const [activeTab, setActiveTab] = useState<Tab>("medicines");

    const [medicines, setMedicines] = useState<Medicine[]>([]);
    const [batches, setBatches] = useState<MedicineBatch[]>([]);
    const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
    const [inventorySummary, setInventorySummary] =
        useState<InventorySummary>({
            totalBatches: 0,
            expiredBatches: 0,
            expiringWithin30Days: 0,
        });

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [success, setSuccess] = useState("");
    const [search, setSearch] = useState("");

    const [medicineModal, setMedicineModal] = useState(false);
    const [batchModal, setBatchModal] = useState(false);
    const [dispenseModal, setDispenseModal] = useState(false);

    const [editingMedicine, setEditingMedicine] =
        useState<Medicine | null>(null);
    const [selectedMedicine, setSelectedMedicine] =
        useState<Medicine | null>(null);
    const [selectedPrescription, setSelectedPrescription] =
        useState<Prescription | null>(null);
    const [selectedItem, setSelectedItem] =
        useState<PrescriptionItem | null>(null);

    const [dispenseQuantity, setDispenseQuantity] = useState("1");

    const [medicineForm, setMedicineForm] = useState({
        code: "",
        name: "",
        genericName: "",
        unit: "tablets",
        reorderLevel: "10",
    });

    const [batchForm, setBatchForm] = useState({
        batchNumber: "",
        expiryDate: "",
        quantityReceived: "1",
        purchasePrice: "0",
        sellingPrice: "0",
    });

    const headers = useMemo(
        () => ({ Authorization: `Bearer ${token}` }),
        [token],
    );

    const canRead = permissions.some((permission) =>
        ["pharmacy.read", "pharmacy.manage"].includes(permission),
    );

    const canManage = permissions.includes("pharmacy.manage");

    const canViewPrescriptions = permissions.some((permission) =>
        [
            "prescriptions.read",
            "prescriptions.dispense",
            "pharmacy.manage",
        ].includes(permission),
    );

    const canDispense = permissions.some((permission) =>
        ["prescriptions.dispense", "pharmacy.manage"].includes(permission),
    );

    const loadData = useCallback(async () => {
        if (!canRead) {
            setLoading(false);
            return;
        }

        setLoading(true);
        setError("");

        try {
            const requests = [
                api.get("/pharmacy/medicines", { headers }),
                api.get("/pharmacy/inventory", { headers }),
            ];

            const [medicineResponse, inventoryResponse] =
                await Promise.all(requests);

            setMedicines(
                unwrap<Medicine[]>(medicineResponse) ?? [],
            );

            const inventory = unwrap<{
                batches: MedicineBatch[];
                summary: InventorySummary;
            }>(inventoryResponse);

            setBatches(inventory?.batches ?? []);
            setInventorySummary(
                inventory?.summary ?? {
                    totalBatches: 0,
                    expiredBatches: 0,
                    expiringWithin30Days: 0,
                },
            );

            if (canViewPrescriptions) {
                const prescriptionResponse = await api.get(
                    "/pharmacy/prescriptions",
                    { headers },
                );

                setPrescriptions(
                    unwrap<Prescription[]>(prescriptionResponse) ?? [],
                );
            } else {
                setPrescriptions([]);
            }
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setLoading(false);
        }
    }, [headers, canRead, canViewPrescriptions]);

    useEffect(() => {
        void loadData();
    }, [loadData]);

    const filteredMedicines = useMemo(() => {
        const term = search.trim().toLowerCase();

        if (!term) return medicines;

        return medicines.filter((medicine) =>
            [
                medicine.code,
                medicine.name,
                medicine.genericName ?? "",
            ].some((value) => value.toLowerCase().includes(term)),
        );
    }, [medicines, search]);

    const filteredBatches = useMemo(() => {
        const term = search.trim().toLowerCase();

        if (!term) return batches;

        return batches.filter((batch) =>
            [
                batch.medicine?.name ?? "",
                batch.medicine?.code ?? "",
                batch.batchNumber,
            ].some((value) => value.toLowerCase().includes(term)),
        );
    }, [batches, search]);

    const filteredPrescriptions = useMemo(() => {
        const term = search.trim().toLowerCase();

        if (!term) return prescriptions;

        return prescriptions.filter((prescription) => {
            const patientName =
                `${prescription.patient?.firstName ?? ""} ${prescription.patient?.lastName ?? ""}`;

            return (
                patientName.toLowerCase().includes(term) ||
                (prescription.patient?.patientNo ?? "")
                    .toLowerCase()
                    .includes(term) ||
                prescription.items.some((item) =>
                    item.medicine?.name.toLowerCase().includes(term),
                )
            );
        });
    }, [prescriptions, search]);

    function openAddMedicine() {
        setEditingMedicine(null);
        setMedicineForm({
            code: "",
            name: "",
            genericName: "",
            unit: "tablets",
            reorderLevel: "10",
        });
        setError("");
        setMedicineModal(true);
    }

    function openEditMedicine(medicine: Medicine) {
        setEditingMedicine(medicine);
        setMedicineForm({
            code: medicine.code,
            name: medicine.name,
            genericName: medicine.genericName ?? "",
            unit: medicine.unit,
            reorderLevel: String(medicine.reorderLevel),
        });
        setError("");
        setMedicineModal(true);
    }

    async function submitMedicine(
        event: React.FormEvent<HTMLFormElement>,
    ) {
        event.preventDefault();

        if (saving) return;

        setSaving(true);
        setError("");
        setSuccess("");

        const payload = {
            code: medicineForm.code.trim(),
            name: medicineForm.name.trim(),
            genericName: medicineForm.genericName.trim() || null,
            unit: medicineForm.unit.trim(),
            reorderLevel: Number(medicineForm.reorderLevel),
        };

        try {
            if (editingMedicine) {
                await api.patch(
                    `/pharmacy/medicines/${editingMedicine.id}`,
                    payload,
                    { headers },
                );
                setSuccess("Medicine updated successfully.");
            } else {
                await api.post("/pharmacy/medicines", payload, {
                    headers,
                });
                setSuccess("Medicine created successfully.");
            }

            setMedicineModal(false);
            await loadData();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    function openReceiveStock(medicine: Medicine) {
        setSelectedMedicine(medicine);
        setBatchForm({
            batchNumber: "",
            expiryDate: "",
            quantityReceived: "1",
            purchasePrice: "0",
            sellingPrice: "0",
        });
        setError("");
        setBatchModal(true);
    }

    async function submitBatch(
        event: React.FormEvent<HTMLFormElement>,
    ) {
        event.preventDefault();

        if (saving || !selectedMedicine) return;

        setSaving(true);
        setError("");
        setSuccess("");

        try {
            await api.post(
                `/pharmacy/medicines/${selectedMedicine.id}/batches`,
                {
                    batchNumber: batchForm.batchNumber.trim(),
                    expiryDate: batchForm.expiryDate,
                    quantityReceived: Number(batchForm.quantityReceived),
                    purchasePrice: Number(batchForm.purchasePrice),
                    sellingPrice: Number(batchForm.sellingPrice),
                },
                { headers },
            );

            setBatchModal(false);
            setSuccess("Stock batch received successfully.");
            await loadData();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    function openDispense(
        prescription: Prescription,
        item: PrescriptionItem,
    ) {
        setSelectedPrescription(prescription);
        setSelectedItem(item);
        setDispenseQuantity(
            String(
                Math.max(
                    1,
                    item.quantity - item.dispensedQuantity,
                ),
            ),
        );
        setError("");
        setDispenseModal(true);
    }

    async function submitDispense(
        event: React.FormEvent<HTMLFormElement>,
    ) {
        event.preventDefault();

        if (!selectedPrescription || !selectedItem || saving) return;

        const quantity = Number(dispenseQuantity);
        const remaining =
            selectedItem.quantity - selectedItem.dispensedQuantity;

        if (
            !Number.isInteger(quantity) ||
            quantity <= 0 ||
            quantity > remaining
        ) {
            setError("Enter a valid quantity within the remaining prescribed amount.");
            return;
        }

        setSaving(true);
        setError("");
        setSuccess("");

        try {
            await api.post(
                `/pharmacy/prescriptions/${selectedPrescription.id}/items/${selectedItem.id}/dispense`,
                { quantity },
                { headers },
            );

            setDispenseModal(false);
            setSuccess("Medicine dispensed successfully.");
            await loadData();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    const lowStockCount = medicines.filter(
        (medicine) => medicine.lowStock,
    ).length;

    const pendingPrescriptions = prescriptions.filter(
        (prescription) =>
            prescription.status === "ISSUED" ||
            prescription.status === "PARTIALLY_DISPENSED",
    ).length;

    if (!canRead) {
        return (
            <section className="medical-records-page">
                <div className="medical-records-alert error">
                    You do not have permission to view pharmacy information.
                </div>
            </section>
        );
    }

    return (
        <section className="medical-records-page pharmacy-page">
            <div className="medical-records-toolbar">
                <div>
                    <p className="medical-records-eyebrow">
                        MEDICINE & INVENTORY OPERATIONS
                    </p>
                    <h2>Pharmacy Management</h2>
                    <p className="medical-records-subtitle">
                        Manage medicine catalogue, stock and prescription dispensing.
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

                    {canManage && activeTab === "medicines" && (
                        <button
                            className="medical-records-primary-btn"
                            onClick={openAddMedicine}
                        >
                            <Plus size={17} /> Add medicine
                        </button>
                    )}
                </div>
            </div>

            {error && (
                <div className="medical-records-alert error">{error}</div>
            )}

            {success && (
                <div className="medical-records-alert success">{success}</div>
            )}

            <div className="medical-records-summary">
                <div className="medical-records-stat">
                    <span>Medicines</span>
                    <strong>{medicines.length}</strong>
                </div>

                <div className="medical-records-stat">
                    <span>Low stock</span>
                    <strong>{lowStockCount}</strong>
                </div>

                <div className="medical-records-stat">
                    <span>Expired batches</span>
                    <strong>{inventorySummary.expiredBatches}</strong>
                </div>

                <div className="medical-records-stat">
                    <span>Pending prescriptions</span>
                    <strong>{pendingPrescriptions}</strong>
                </div>
            </div>

            <div className="laboratory-tabs">
                <button
                    className={activeTab === "medicines" ? "active" : ""}
                    onClick={() => {
                        setActiveTab("medicines");
                        setSearch("");
                        setError("");
                    }}
                >
                    <Package size={16} /> Medicine catalogue
                </button>

                <button
                    className={activeTab === "inventory" ? "active" : ""}
                    onClick={() => {
                        setActiveTab("inventory");
                        setSearch("");
                        setError("");
                    }}
                >
                    <ClipboardList size={16} /> Inventory
                </button>

                {canViewPrescriptions && (
                    <button
                        className={activeTab === "prescriptions" ? "active" : ""}
                        onClick={() => {
                            setActiveTab("prescriptions");
                            setSearch("");
                            setError("");
                        }}
                    >
                        <ShoppingCart size={16} /> Prescriptions
                    </button>
                )}
            </div>

            <div className="medical-records-controls">
                <div className="medical-records-search">
                    <Search size={17} />
                    <input
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={
                            activeTab === "medicines"
                                ? "Search medicine name, code or generic name..."
                                : activeTab === "inventory"
                                    ? "Search medicine or batch number..."
                                    : "Search patient or medicine..."
                        }
                    />
                </div>
            </div>

            {loading ? (
                <div className="medical-records-empty">
                    Loading pharmacy information...
                </div>
            ) : (
                <>
                    {activeTab === "medicines" && (
                        <div className="medical-records-table-wrap">
                            <table className="medical-records-table">
                                <thead>
                                    <tr>
                                        <th>Medicine</th>
                                        <th>Code</th>
                                        <th>Unit</th>
                                        <th>Available stock</th>
                                        <th>Reorder level</th>
                                        <th>Status</th>
                                        {canManage && <th>Actions</th>}
                                    </tr>
                                </thead>

                                <tbody>
                                    {filteredMedicines.map((medicine) => (
                                        <tr key={medicine.id}>
                                            <td>
                                                <strong>{medicine.name}</strong>
                                                <small>{medicine.genericName || "—"}</small>
                                            </td>
                                            <td>{medicine.code}</td>
                                            <td>{medicine.unit}</td>
                                            <td>
                                                <strong>{medicine.totalStock ?? 0}</strong>
                                            </td>
                                            <td>{medicine.reorderLevel}</td>
                                            <td>
                                                {!medicine.isActive ? (
                                                    <span className={statusClass("inactive")}>
                                                        Inactive
                                                    </span>
                                                ) : medicine.lowStock ? (
                                                    <span className={statusClass("requested")}>
                                                        Low stock
                                                    </span>
                                                ) : (
                                                    <span className={statusClass("completed")}>
                                                        In stock
                                                    </span>
                                                )}
                                            </td>

                                            {canManage && (
                                                <td>
                                                    <div className="medical-records-row-actions">
                                                        <button
                                                            onClick={() => openEditMedicine(medicine)}
                                                        >
                                                            Edit
                                                        </button>
                                                        <button
                                                            onClick={() => openReceiveStock(medicine)}
                                                            disabled={!medicine.isActive}
                                                        >
                                                            Receive stock
                                                        </button>
                                                    </div>
                                                </td>
                                            )}
                                        </tr>
                                    ))}

                                    {filteredMedicines.length === 0 && (
                                        <tr>
                                            <td colSpan={canManage ? 7 : 6}>
                                                <div className="medical-records-empty">
                                                    <Package size={25} />
                                                    <strong>No medicines found</strong>
                                                    <span>
                                                        Add medicines to build the pharmacy catalogue.
                                                    </span>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    )}

                    {activeTab === "inventory" && (
                        <>
                            <div className="pharmacy-inventory-notice">
                                <AlertTriangle size={17} />
                                <span>
                                    {inventorySummary.expiringWithin30Days} batch(es) expire
                                    within 30 days. Expired stock is excluded from dispensing.
                                </span>
                            </div>

                            <div className="medical-records-table-wrap">
                                <table className="medical-records-table">
                                    <thead>
                                        <tr>
                                            <th>Medicine</th>
                                            <th>Batch number</th>
                                            <th>Received quantity</th>
                                            <th>Available quantity</th>
                                            <th>Expiry date</th>
                                            <th>Stock status</th>
                                        </tr>
                                    </thead>

                                    <tbody>
                                        {filteredBatches.map((batch) => {
                                            const expired =
                                                new Date(batch.expiryDate).getTime() <
                                                new Date(new Date().setHours(0, 0, 0, 0)).getTime();

                                            const daysUntilExpiry = Math.ceil(
                                                (new Date(batch.expiryDate).getTime() -
                                                    new Date().setHours(0, 0, 0, 0)) /
                                                86400000,
                                            );

                                            return (
                                                <tr key={batch.id}>
                                                    <td>
                                                        <strong>{batch.medicine.name}</strong>
                                                        <small>{batch.medicine.code}</small>
                                                    </td>
                                                    <td>{batch.batchNumber}</td>
                                                    <td>{batch.quantityReceived}</td>
                                                    <td>{batch.quantityAvailable}</td>
                                                    <td>{formatDate(batch.expiryDate)}</td>
                                                    <td>
                                                        {expired ? (
                                                            <span className={statusClass("cancelled")}>
                                                                Expired
                                                            </span>
                                                        ) : daysUntilExpiry <= 30 ? (
                                                            <span className={statusClass("requested")}>
                                                                Expiring soon
                                                            </span>
                                                        ) : (
                                                            <span className={statusClass("completed")}>
                                                                Available
                                                            </span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}

                                        {filteredBatches.length === 0 && (
                                            <tr>
                                                <td colSpan={6}>
                                                    <div className="medical-records-empty">
                                                        <ClipboardList size={25} />
                                                        <strong>No inventory batches found</strong>
                                                        <span>
                                                            Received medicine batches will appear here.
                                                        </span>
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </>
                    )}

                    {activeTab === "prescriptions" && canViewPrescriptions && (
                        <div className="pharmacy-prescriptions">
                            {filteredPrescriptions.map((prescription) => {
                                const patientName =
                                    `${prescription.patient?.firstName ?? ""} ${prescription.patient?.lastName ?? ""}`.trim();

                                return (
                                    <article
                                        className="laboratory-order-card"
                                        key={prescription.id}
                                    >
                                        <div className="laboratory-order-heading">
                                            <div>
                                                <h3>{patientName || "Patient"}</h3>
                                                <span>
                                                    Patient no: {prescription.patient?.patientNo ?? "—"}
                                                </span>
                                            </div>

                                            <span className={statusClass(prescription.status)}>
                                                {prescription.status.replaceAll("_", " ")}
                                            </span>
                                        </div>

                                        <div className="laboratory-order-meta">
                                            <span>
                                                Issued: {formatDate(prescription.issuedAt)}
                                            </span>
                                            <span>
                                                {prescription.items.length} medicine item(s)
                                            </span>
                                        </div>

                                        <div className="laboratory-items">
                                            {prescription.items.map((item) => {
                                                const remaining =
                                                    item.quantity - item.dispensedQuantity;

                                                return (
                                                    <div className="laboratory-item" key={item.id}>
                                                        <div className="laboratory-item-main">
                                                            <strong>{item.medicine.name}</strong>
                                                            <small>
                                                                {item.dosage} · {item.frequency}
                                                                {item.duration
                                                                    ? ` · ${item.duration}`
                                                                    : ""}
                                                            </small>
                                                            {item.instructions && (
                                                                <small>{item.instructions}</small>
                                                            )}
                                                        </div>

                                                        <div className="pharmacy-prescription-quantity">
                                                            <span>
                                                                {item.dispensedQuantity} / {item.quantity}
                                                                {" "}dispensed
                                                            </span>

                                                            {canDispense && remaining > 0 && (
                                                                <button
                                                                    className="medical-records-secondary-btn"
                                                                    onClick={() =>
                                                                        openDispense(prescription, item)
                                                                    }
                                                                >
                                                                    Dispense
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </article>
                                );
                            })}

                            {filteredPrescriptions.length === 0 && (
                                <div className="medical-records-empty">
                                    <ShoppingCart size={25} />
                                    <strong>No prescriptions found</strong>
                                    <span>
                                        Prescriptions issued by doctors will appear here.
                                    </span>
                                </div>
                            )}
                        </div>
                    )}
                </>
            )}

            {medicineModal && (
                <div className="medical-records-overlay">
                    <div className="medical-records-modal">
                        <div className="medical-records-modal-heading">
                            <div>
                                <h3>
                                    {editingMedicine ? "Edit medicine" : "Add medicine"}
                                </h3>
                                <p>Enter the medicine catalogue information.</p>
                            </div>
                            <button
                                className="medical-records-close"
                                onClick={() => setMedicineModal(false)}
                                aria-label="Close"
                            >
                                <X size={19} />
                            </button>
                        </div>

                        <form onSubmit={submitMedicine}>
                            <div className="medical-records-form-grid">
                                <label>
                                    Medicine code
                                    <input
                                        required
                                        value={medicineForm.code}
                                        onChange={(event) =>
                                            setMedicineForm({
                                                ...medicineForm,
                                                code: event.target.value,
                                            })
                                        }
                                    />
                                </label>

                                <label>
                                    Medicine name
                                    <input
                                        required
                                        value={medicineForm.name}
                                        onChange={(event) =>
                                            setMedicineForm({
                                                ...medicineForm,
                                                name: event.target.value,
                                            })
                                        }
                                    />
                                </label>

                                <label>
                                    Generic name
                                    <input
                                        value={medicineForm.genericName}
                                        onChange={(event) =>
                                            setMedicineForm({
                                                ...medicineForm,
                                                genericName: event.target.value,
                                            })
                                        }
                                    />
                                </label>

                                <label>
                                    Unit
                                    <input
                                        required
                                        value={medicineForm.unit}
                                        onChange={(event) =>
                                            setMedicineForm({
                                                ...medicineForm,
                                                unit: event.target.value,
                                            })
                                        }
                                        placeholder="tablets, bottles, boxes..."
                                    />
                                </label>

                                <label className="medical-records-form-wide">
                                    Reorder level
                                    <input
                                        type="number"
                                        min="0"
                                        step="1"
                                        required
                                        value={medicineForm.reorderLevel}
                                        onChange={(event) =>
                                            setMedicineForm({
                                                ...medicineForm,
                                                reorderLevel: event.target.value,
                                            })
                                        }
                                    />
                                </label>
                            </div>

                            <div className="medical-records-modal-footer">
                                <button
                                    type="button"
                                    className="medical-records-secondary-btn"
                                    onClick={() => setMedicineModal(false)}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="medical-records-primary-btn"
                                    disabled={saving}
                                >
                                    {saving ? "Saving..." : "Save medicine"}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {batchModal && selectedMedicine && (
                <div className="medical-records-overlay">
                    <div className="medical-records-modal">
                        <div className="medical-records-modal-heading">
                            <div>
                                <h3>Receive stock</h3>
                                <p>{selectedMedicine.name}</p>
                            </div>
                            <button
                                className="medical-records-close"
                                onClick={() => setBatchModal(false)}
                                aria-label="Close"
                            >
                                <X size={19} />
                            </button>
                        </div>

                        <form onSubmit={submitBatch}>
                            <div className="medical-records-form-grid">
                                <label className="medical-records-form-wide">
                                    Batch number
                                    <input
                                        required
                                        value={batchForm.batchNumber}
                                        onChange={(event) =>
                                            setBatchForm({
                                                ...batchForm,
                                                batchNumber: event.target.value,
                                            })
                                        }
                                    />
                                </label>

                                <label>
                                    Expiry date
                                    <input
                                        type="date"
                                        required
                                        min={new Date().toISOString().slice(0, 10)}
                                        value={batchForm.expiryDate}
                                        onChange={(event) =>
                                            setBatchForm({
                                                ...batchForm,
                                                expiryDate: event.target.value,
                                            })
                                        }
                                    />
                                </label>

                                <label>
                                    Quantity received
                                    <input
                                        type="number"
                                        min="1"
                                        step="1"
                                        required
                                        value={batchForm.quantityReceived}
                                        onChange={(event) =>
                                            setBatchForm({
                                                ...batchForm,
                                                quantityReceived: event.target.value,
                                            })
                                        }
                                    />
                                </label>

                                <label>
                                    Purchase price
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        required
                                        value={batchForm.purchasePrice}
                                        onChange={(event) =>
                                            setBatchForm({
                                                ...batchForm,
                                                purchasePrice: event.target.value,
                                            })
                                        }
                                    />
                                </label>

                                <label>
                                    Selling price
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        required
                                        value={batchForm.sellingPrice}
                                        onChange={(event) =>
                                            setBatchForm({
                                                ...batchForm,
                                                sellingPrice: event.target.value,
                                            })
                                        }
                                    />
                                </label>
                            </div>

                            <div className="medical-records-modal-footer">
                                <button
                                    type="button"
                                    className="medical-records-secondary-btn"
                                    onClick={() => setBatchModal(false)}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="medical-records-primary-btn"
                                    disabled={saving}
                                >
                                    {saving ? "Saving..." : "Receive stock"}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {dispenseModal && selectedPrescription && selectedItem && (
                <div className="medical-records-overlay">
                    <div className="medical-records-modal">
                        <div className="medical-records-modal-heading">
                            <div>
                                <h3>Dispense medicine</h3>
                                <p>{selectedItem.medicine.name}</p>
                            </div>
                            <button
                                className="medical-records-close"
                                onClick={() => setDispenseModal(false)}
                                aria-label="Close"
                            >
                                <X size={19} />
                            </button>
                        </div>

                        <form onSubmit={submitDispense}>
                            <div className="medical-records-detail-grid">
                                <div>
                                    <span>Prescribed quantity</span>
                                    <strong>{selectedItem.quantity}</strong>
                                </div>
                                <div>
                                    <span>Already dispensed</span>
                                    <strong>{selectedItem.dispensedQuantity}</strong>
                                </div>
                                <div>
                                    <span>Remaining quantity</span>
                                    <strong>
                                        {selectedItem.quantity -
                                            selectedItem.dispensedQuantity}
                                    </strong>
                                </div>
                            </div>

                            <div className="medical-records-form-grid">
                                <label className="medical-records-form-wide">
                                    Quantity to dispense
                                    <input
                                        type="number"
                                        min="1"
                                        max={
                                            selectedItem.quantity -
                                            selectedItem.dispensedQuantity
                                        }
                                        step="1"
                                        required
                                        value={dispenseQuantity}
                                        onChange={(event) =>
                                            setDispenseQuantity(event.target.value)
                                        }
                                    />
                                </label>
                            </div>

                            <div className="medical-records-modal-footer">
                                <button
                                    type="button"
                                    className="medical-records-secondary-btn"
                                    onClick={() => setDispenseModal(false)}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="medical-records-primary-btn"
                                    disabled={saving}
                                >
                                    {saving ? "Dispensing..." : "Confirm dispensing"}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </section>
    );
}
