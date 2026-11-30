
import { useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";
import {
    FileText,
    Plus,
    RefreshCw,
    Search,
    CreditCard,
    Receipt,
    
    Printer,
    X,
} from "lucide-react";

const api = axios.create({
    baseURL: import.meta.env.VITE_API_URL,
});

type Patient = {
    id: string;
    patientNo: string;
    firstName: string;
    lastName: string;
};

type InvoiceItem = {
    id: string;
    description: string;
    category: string;
    quantity: number;
    unitPrice: string | number;
    amount: string | number;
};

type Payment = {
    id: string;
    receiptNo: string;
    amount: string | number;
    method: string;
    reference: string | null;
    paidAt: string;
    receivedBy?: { username: string };
};

type Invoice = {
    id: string;
    invoiceNo: string;
    status: "DRAFT" | "ISSUED" | "PARTIALLY_PAID" | "PAID" | "VOID";
    subtotal: string | number;
    discount: string | number;
    tax: string | number;
    total: string | number;
    createdAt: string;
    issuedAt: string | null;
    dueAt: string | null;
    patient: Patient;
    items: InvoiceItem[];
    payments: Payment[];
};

type Props = {
    token: string;
};

type Tab = "invoices" | "create" | "payments" | "receipts";

type DraftItem = {
    description: string;
    category: string;
    quantity: number;
    unitPrice: string;
};

const categories = [
    "CONSULTATION",
    "LABORATORY",
    "PHARMACY",
    "ADMISSION",
    "OTHER",
];

const money = (value: string | number) =>
    `LKR ${Number(value || 0).toLocaleString("en-LK", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;

const getError = (error: any) =>
    error.response?.data?.message ||
    error.message ||
    "Something went wrong. Please try again.";

export default function BillingPage({ token }: Props) {
    const [activeTab, setActiveTab] = useState<Tab>("invoices");
    const [invoices, setInvoices] = useState<Invoice[]>([]);
    const [patients, setPatients] = useState<Patient[]>([]);
    const [payments, setPayments] = useState<Payment[]>([]);
    const [selectedReceipt, setSelectedReceipt] = useState<any>(null);
    const [search, setSearch] = useState("");
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [patientId, setPatientId] = useState("");
    const [discount, setDiscount] = useState("0.00");
    const [tax, setTax] = useState("0.00");
    const [dueAt, setDueAt] = useState("");
    const [items, setItems] = useState<DraftItem[]>([
        {
            description: "",
            category: "CONSULTATION",
            quantity: 1,
            unitPrice: "",
        },
    ]);
    const [paymentInvoiceId, setPaymentInvoiceId] = useState("");
    const [paymentAmount, setPaymentAmount] = useState("");
    const [paymentMethod, setPaymentMethod] = useState("CASH");
    const [paymentReference, setPaymentReference] = useState("");
    const [submitting, setSubmitting] = useState(false);

    const headers = useMemo(
        () => ({ Authorization: `Bearer ${token}` }),
        [token],
    );

    const loadInvoices = useCallback(async () => {
        const response = await api.get("/billing/invoices", {
            headers,
            params: search.trim() ? { search: search.trim() } : {},
        });
        setInvoices(response.data.data);
    }, [headers, search]);

    const loadPatients = useCallback(async () => {
        const response = await api.get("/patients", { headers });
        const result = response.data.data;
        setPatients(Array.isArray(result) ? result : result?.patients ?? []);
    }, [headers]);

    const loadPayments = useCallback(async () => {
        const response = await api.get("/billing/payments", { headers });
        setPayments(response.data.data);
    }, [headers]);

    const refresh = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            await Promise.all([loadInvoices(), loadPayments()]);
        } catch (err) {
            setError(getError(err));
        } finally {
            setLoading(false);
        }
    }, [loadInvoices, loadPayments]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    useEffect(() => {
        if (activeTab === "create") {
            loadPatients().catch((err) => setError(getError(err)));
        }
    }, [activeTab, loadPatients]);

    const totals = useMemo(() => {
        const subtotal = items.reduce(
            (sum, item) =>
                sum + (Number(item.unitPrice) || 0) * item.quantity,
            0,
        );
        const total = Math.max(
            0,
            subtotal - (Number(discount) || 0) + (Number(tax) || 0),
        );
        return { subtotal, total };
    }, [items, discount, tax]);

    const outstanding = (invoice: Invoice) =>
        Math.max(
            0,
            Number(invoice.total) -
            invoice.payments.reduce(
                (sum, payment) => sum + Number(payment.amount),
                0,
            ),
        );

    const updateItem = (
        index: number,
        field: keyof DraftItem,
        value: string | number,
    ) => {
        setItems((current) =>
            current.map((item, i) =>
                i === index ? { ...item, [field]: value } : item,
            ),
        );
    };

    const createInvoice = async (event: React.FormEvent) => {
        event.preventDefault();
        setError("");
        setNotice("");

        if (!patientId) {
            setError("Please select a patient.");
            return;
        }

        if (
            items.some(
                (item) =>
                    !item.description.trim() ||
                    !item.unitPrice ||
                    Number(item.unitPrice) <= 0,
            )
        ) {
            setError("Complete every charge description and valid unit price.");
            return;
        }

        setSubmitting(true);
        try {
            const response = await api.post(
                "/billing/invoices",
                {
                    patientId,
                    discount,
                    tax,
                    dueAt: dueAt
                        ? new Date(`${dueAt}T00:00:00`).toISOString()
                        : undefined,
                    items: items.map((item) => ({
                        description: item.description.trim(),
                        category: item.category,
                        quantity: Number(item.quantity),
                        unitPrice: Number(item.unitPrice).toFixed(2),
                    })),
                },
                { headers },
            );

            setNotice(
                `Draft invoice ${response.data.data.invoiceNo} created successfully.`,
            );
            setPatientId("");
            setDiscount("0.00");
            setTax("0.00");
            setDueAt("");
            setItems([
                {
                    description: "",
                    category: "CONSULTATION",
                    quantity: 1,
                    unitPrice: "",
                },
            ]);
            await loadInvoices();
            setActiveTab("invoices");
        } catch (err) {
            setError(getError(err));
        } finally {
            setSubmitting(false);
        }
    };

    const issueInvoice = async (invoiceId: string) => {
        if (!window.confirm("Issue this invoice? Issued invoices cannot be edited.")) {
            return;
        }

        setError("");
        setNotice("");
        try {
            const response = await api.patch(
                `/billing/invoices/${invoiceId}/issue`,
                {},
                { headers },
            );
            setNotice(response.data.message);
            await loadInvoices();
        } catch (err) {
            setError(getError(err));
        }
    };

    const recordPayment = async (event: React.FormEvent) => {
        event.preventDefault();
        setError("");
        setNotice("");

        if (!paymentInvoiceId || Number(paymentAmount) <= 0) {
            setError("Select an invoice and enter a valid payment amount.");
            return;
        }

        setSubmitting(true);
        try {
            const response = await api.post(
                `/billing/invoices/${paymentInvoiceId}/payments`,
                {
                    amount: Number(paymentAmount).toFixed(2),
                    method: paymentMethod,
                    reference: paymentReference.trim() || undefined,
                },
                { headers },
            );

            setNotice(
                `Payment recorded. Remaining balance: ${money(
                    response.data.data.outstandingBalance,
                )}`,
            );
            setPaymentAmount("");
            setPaymentReference("");
            await Promise.all([loadInvoices(), loadPayments()]);
            setActiveTab("payments");
        } catch (err) {
            setError(getError(err));
        } finally {
            setSubmitting(false);
        }
    };

    const viewReceipt = async (paymentId: string) => {
        setError("");
        try {
            const response = await api.get(
                `/billing/payments/${paymentId}/receipt`,
                { headers },
            );
            setSelectedReceipt(response.data.data);
            setActiveTab("receipts");
        } catch (err) {
            setError(getError(err));
        }
    };

    const selectedInvoice = invoices.find(
        (invoice) => invoice.id === paymentInvoiceId,
    );

    const tabs: { id: Tab; label: string; icon: typeof FileText }[] = [
        { id: "invoices", label: "Invoices", icon: FileText },
        { id: "create", label: "Generate invoice", icon: Plus },
        { id: "payments", label: "Payments", icon: CreditCard },
        { id: "receipts", label: "Receipts", icon: Receipt },
    ];

    return (
        <div className="billing-page">
            <div className="billing-summary-grid">
                <div className="billing-summary-card">
                    <span>Total invoices</span>
                    <strong>{invoices.length}</strong>
                    <small>Recorded invoices</small>
                </div>
                <div className="billing-summary-card">
                    <span>Issued invoices</span>
                    <strong>
                        {invoices.filter((invoice) =>
                            ["ISSUED", "PARTIALLY_PAID"].includes(invoice.status),
                        ).length}
                    </strong>
                    <small>Awaiting settlement</small>
                </div>
                <div className="billing-summary-card">
                    <span>Payments received</span>
                    <strong>{payments.length}</strong>
                    <small>Recorded transactions</small>
                </div>
                <div className="billing-summary-card">
                    <span>Outstanding balance</span>
                    <strong>
                        {money(
                            invoices.reduce(
                                (sum, invoice) =>
                                    sum +
                                    (["ISSUED", "PARTIALLY_PAID"].includes(invoice.status)
                                        ? outstanding(invoice)
                                        : 0),
                                0,
                            ),
                        )}
                    </strong>
                    <small>Across issued invoices</small>
                </div>
            </div>

            <div className="billing-toolbar">
                <div className="billing-tabs">
                    {tabs.map((tab) => {
                        const Icon = tab.icon;
                        return (
                            <button
                                key={tab.id}
                                className={activeTab === tab.id ? "billing-tab active" : "billing-tab"}
                                onClick={() => {
                                    setActiveTab(tab.id);
                                    setError("");
                                    setNotice("");
                                }}
                            >
                                <Icon size={17} />
                                {tab.label}
                            </button>
                        );
                    })}
                </div>
                <button className="billing-refresh" onClick={refresh} disabled={loading}>
                    <RefreshCw size={16} className={loading ? "billing-spin" : ""} />
                    Refresh
                </button>
            </div>

            {error && <div className="billing-alert error">{error}</div>}
            {notice && <div className="billing-alert success">{notice}</div>}

            {activeTab === "invoices" && (
                <section className="billing-panel">
                    <div className="billing-panel-heading">
                        <div>
                            <h2>Invoice management</h2>
                            <p>Search, review and issue patient invoices.</p>
                        </div>
                        <div className="billing-search">
                            <Search size={17} />
                            <input
                                placeholder="Search invoice or patient"
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                            />
                        </div>
                    </div>

                    <div className="billing-table-wrap">
                        <table className="billing-table">
                            <thead>
                                <tr>
                                    <th>Invoice</th>
                                    <th>Patient</th>
                                    <th>Date</th>
                                    <th>Total</th>
                                    <th>Balance</th>
                                    <th>Status</th>
                                    <th>Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {invoices.map((invoice) => (
                                    <tr key={invoice.id}>
                                        <td><strong>{invoice.invoiceNo}</strong></td>
                                        <td>
                                            {invoice.patient.firstName} {invoice.patient.lastName}
                                            <small>{invoice.patient.patientNo}</small>
                                        </td>
                                        <td>{new Date(invoice.createdAt).toLocaleDateString()}</td>
                                        <td>{money(invoice.total)}</td>
                                        <td>{money(outstanding(invoice))}</td>
                                        <td>
                                            <span className={`billing-status ${invoice.status.toLowerCase()}`}>
                                                {invoice.status.replaceAll("_", " ")}
                                            </span>
                                        </td>
                                        <td>
                                            {invoice.status === "DRAFT" ? (
                                                <button
                                                    className="billing-small-button"
                                                    onClick={() => issueInvoice(invoice.id)}
                                                >
                                                    Issue
                                                </button>
                                            ) : ["ISSUED", "PARTIALLY_PAID"].includes(invoice.status) ? (
                                                <button
                                                    className="billing-small-button"
                                                    onClick={() => {
                                                        setPaymentInvoiceId(invoice.id);
                                                        setActiveTab("payments");
                                                    }}
                                                >
                                                    Receive payment
                                                </button>
                                            ) : (
                                                <span className="billing-muted">—</span>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                                {!invoices.length && (
                                    <tr>
                                        <td colSpan={7} className="billing-empty">
                                            {loading ? "Loading invoices..." : "No invoices found."}
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            {activeTab === "create" && (
                <section className="billing-panel">
                    <div className="billing-panel-heading">
                        <div>
                            <h2>Generate invoice</h2>
                            <p>Create a draft invoice with itemized hospital charges.</p>
                        </div>
                    </div>

                    <form onSubmit={createInvoice} className="billing-form">
                        <label>
                            Patient
                            <select
                                value={patientId}
                                onChange={(event) => setPatientId(event.target.value)}
                                required
                            >
                                <option value="">Select patient</option>
                                {patients.map((patient) => (
                                    <option key={patient.id} value={patient.id}>
                                        {patient.patientNo} — {patient.firstName} {patient.lastName}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <div className="billing-section-title">Invoice items</div>
                        {items.map((item, index) => (
                            <div className="billing-item-row" key={index}>
                                <label>
                                    Description
                                    <input
                                        value={item.description}
                                        onChange={(event) =>
                                            updateItem(index, "description", event.target.value)
                                        }
                                        placeholder="e.g. General consultation"
                                        required
                                    />
                                </label>
                                <label>
                                    Category
                                    <select
                                        value={item.category}
                                        onChange={(event) =>
                                            updateItem(index, "category", event.target.value)
                                        }
                                    >
                                        {categories.map((category) => (
                                            <option key={category} value={category}>
                                                {category}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label>
                                    Qty
                                    <input
                                        type="number"
                                        min="1"
                                        max="100000"
                                        value={item.quantity}
                                        onChange={(event) =>
                                            updateItem(index, "quantity", Number(event.target.value))
                                        }
                                        required
                                    />
                                </label>
                                <label>
                                    Unit price (LKR)
                                    <input
                                        type="number"
                                        min="0.01"
                                        step="0.01"
                                        value={item.unitPrice}
                                        onChange={(event) =>
                                            updateItem(index, "unitPrice", event.target.value)
                                        }
                                        required
                                    />
                                </label>
                                <div className="billing-item-total">
                                    {money((Number(item.unitPrice) || 0) * item.quantity)}
                                    {items.length > 1 && (
                                        <button
                                            type="button"
                                            className="billing-remove-item"
                                            onClick={() =>
                                                setItems((current) =>
                                                    current.filter((_, i) => i !== index),
                                                )
                                            }
                                            aria-label="Remove invoice item"
                                        >
                                            <X size={16} />
                                        </button>
                                    )}
                                </div>
                            </div>
                        ))}

                        <button
                            type="button"
                            className="billing-add-item"
                            onClick={() =>
                                setItems((current) => [
                                    ...current,
                                    {
                                        description: "",
                                        category: "CONSULTATION",
                                        quantity: 1,
                                        unitPrice: "",
                                    },
                                ])
                            }
                        >
                            <Plus size={16} /> Add another item
                        </button>

                        <div className="billing-form-bottom">
                            <div className="billing-extra-fields">
                                <label>
                                    Discount (LKR)
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        value={discount}
                                        onChange={(event) => setDiscount(event.target.value)}
                                    />
                                </label>
                                <label>
                                    Tax (LKR)
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        value={tax}
                                        onChange={(event) => setTax(event.target.value)}
                                    />
                                </label>
                                <label>
                                    Due date
                                    <input
                                        type="date"
                                        value={dueAt}
                                        onChange={(event) => setDueAt(event.target.value)}
                                    />
                                </label>
                            </div>

                            <div className="billing-total-box">
                                <div><span>Subtotal</span><strong>{money(totals.subtotal)}</strong></div>
                                <div><span>Discount</span><strong>− {money(discount)}</strong></div>
                                <div><span>Tax</span><strong>{money(tax)}</strong></div>
                                <div className="grand-total"><span>Total</span><strong>{money(totals.total)}</strong></div>
                            </div>
                        </div>

                        <button className="billing-primary-button" disabled={submitting}>
                            {submitting ? "Creating invoice..." : "Create draft invoice"}
                        </button>
                    </form>
                </section>
            )}

            {activeTab === "payments" && (
                <div className="billing-two-column">
                    <section className="billing-panel">
                        <div className="billing-panel-heading">
                            <div>
                                <h2>Receive payment</h2>
                                <p>Record full or partial invoice payments.</p>
                            </div>
                        </div>

                        <form onSubmit={recordPayment} className="billing-form">
                            <label>
                                Invoice
                                <select
                                    value={paymentInvoiceId}
                                    onChange={(event) => setPaymentInvoiceId(event.target.value)}
                                    required
                                >
                                    <option value="">Select an issued invoice</option>
                                    {invoices
                                        .filter((invoice) =>
                                            ["ISSUED", "PARTIALLY_PAID"].includes(invoice.status),
                                        )
                                        .map((invoice) => (
                                            <option key={invoice.id} value={invoice.id}>
                                                {invoice.invoiceNo} — {invoice.patient.firstName}{" "}
                                                {invoice.patient.lastName} — Balance: {money(outstanding(invoice))}
                                            </option>
                                        ))}
                                </select>
                            </label>

                            {selectedInvoice && (
                                <div className="billing-balance-card">
                                    <span>Outstanding balance</span>
                                    <strong>{money(outstanding(selectedInvoice))}</strong>
                                </div>
                            )}

                            <label>
                                Payment amount (LKR)
                                <input
                                    type="number"
                                    min="0.01"
                                    step="0.01"
                                    max={selectedInvoice ? outstanding(selectedInvoice).toFixed(2) : undefined}
                                    value={paymentAmount}
                                    onChange={(event) => setPaymentAmount(event.target.value)}
                                    required
                                />
                            </label>

                            <label>
                                Payment method
                                <select
                                    value={paymentMethod}
                                    onChange={(event) => setPaymentMethod(event.target.value)}
                                >
                                    <option value="CASH">Cash</option>
                                    <option value="CARD">Card</option>
                                    <option value="BANK_TRANSFER">Bank transfer</option>
                                    <option value="OTHER">Other</option>
                                </select>
                            </label>

                            <label>
                                Reference (optional)
                                <input
                                    value={paymentReference}
                                    onChange={(event) => setPaymentReference(event.target.value)}
                                    placeholder="Transaction or reference number"
                                />
                            </label>

                            <button className="billing-primary-button" disabled={submitting}>
                                {submitting ? "Recording payment..." : "Record payment"}
                            </button>
                        </form>
                    </section>

                    <section className="billing-panel">
                        <div className="billing-panel-heading">
                            <div>
                                <h2>Recent payments</h2>
                                <p>Latest recorded transactions.</p>
                            </div>
                        </div>
                        <div className="billing-payment-list">
                            {payments.slice(0, 8).map((payment) => (
                                <div className="billing-payment-row" key={payment.id}>
                                    <div className="billing-payment-icon"><CreditCard size={18} /></div>
                                    <div>
                                        <strong>{payment.receiptNo}</strong>
                                        <small>{new Date(payment.paidAt).toLocaleString()}</small>
                                    </div>
                                    <strong>{money(payment.amount)}</strong>
                                    <button
                                        className="billing-icon-button"
                                        onClick={() => viewReceipt(payment.id)}
                                        aria-label="View receipt"
                                    >
                                        <Receipt size={17} />
                                    </button>
                                </div>
                            ))}
                            {!payments.length && (
                                <p className="billing-empty">No payments recorded yet.</p>
                            )}
                        </div>
                    </section>
                </div>
            )}

            {activeTab === "receipts" && (
                <section className="billing-panel">
                    {selectedReceipt ? (
                        <div className="billing-receipt" id="billing-print-area">
                            <div className="billing-receipt-header">
                                <div>
                                    <span className="billing-receipt-brand">H-Bee Hospital</span>
                                    <p>Payment receipt</p>
                                </div>
                                <button
                                    className="billing-primary-button no-print"
                                    onClick={() => window.print()}
                                >
                                    <Printer size={17} /> Print receipt
                                </button>
                            </div>
                            <div className="billing-receipt-number">
                                <span>Receipt number</span>
                                <strong>{selectedReceipt.receiptNo}</strong>
                            </div>
                            <div className="billing-receipt-details">
                                <div><span>Patient</span><strong>{selectedReceipt.invoice.patient.firstName} {selectedReceipt.invoice.patient.lastName}</strong></div>
                                <div><span>Patient number</span><strong>{selectedReceipt.invoice.patient.patientNo}</strong></div>
                                <div><span>Invoice number</span><strong>{selectedReceipt.invoice.invoiceNo}</strong></div>
                                <div><span>Payment date</span><strong>{new Date(selectedReceipt.paidAt).toLocaleString()}</strong></div>
                                <div><span>Payment method</span><strong>{selectedReceipt.method.replaceAll("_", " ")}</strong></div>
                                <div><span>Reference</span><strong>{selectedReceipt.reference || "—"}</strong></div>
                                <div><span>Received by</span><strong>{selectedReceipt.receivedBy?.username || "—"}</strong></div>
                            </div>
                            <div className="billing-receipt-amount">
                                <span>Amount received</span>
                                <strong>{money(selectedReceipt.amount)}</strong>
                            </div>
                            <p className="billing-receipt-thanks">Thank you. This receipt confirms the payment recorded by H-Bee Hospital.</p>
                            <button
                                className="billing-secondary-button no-print"
                                onClick={() => setSelectedReceipt(null)}
                            >
                                Close receipt
                            </button>
                        </div>
                    ) : (
                        <>
                            <div className="billing-panel-heading">
                                <div>
                                    <h2>Payment receipts</h2>
                                    <p>Select a recorded payment to view and print its receipt.</p>
                                </div>
                            </div>
                            <div className="billing-table-wrap">
                                <table className="billing-table">
                                    <thead>
                                        <tr>
                                            <th>Receipt</th>
                                            <th>Invoice</th>
                                            <th>Patient</th>
                                            <th>Amount</th>
                                            <th>Date</th>
                                            <th>Action</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {payments.map((payment) => (
                                            <tr key={payment.id}>
                                                <td><strong>{payment.receiptNo}</strong></td>
                                                <td>Payment record</td>
                                                <td>—</td>
                                                <td>{money(payment.amount)}</td>
                                                <td>{new Date(payment.paidAt).toLocaleDateString()}</td>
                                                <td>
                                                    <button
                                                        className="billing-small-button"
                                                        onClick={() => viewReceipt(payment.id)}
                                                    >
                                                        View receipt
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                        {!payments.length && (
                                            <tr><td colSpan={6} className="billing-empty">No receipts available.</td></tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </>
                    )}
                </section>
            )}
        </div>
    );
}
