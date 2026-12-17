import { useEffect, useState } from "react";
import { useDispatch } from "react-redux";
import { Link, useNavigate } from "react-router-dom";
import { endpoints } from "../api/client.js";
import Badge from "../components/ui/Badge.jsx";
import Button from "../components/ui/Button.jsx";
import Card from "../components/ui/Card.jsx";
import EmptyState from "../components/ui/EmptyState.jsx";
import PageHeader from "../components/ui/PageHeader.jsx";
import { useToast } from "../components/ui/Toast.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { isOrgAdmin } from "../lib/roles.js";
import { setStores } from "../store/index.js";

export default function StoresPage() {
  const { org, stores, role } = useAuth();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [pos, setPos] = useState("modisoft");
  const [error, setError] = useState("");
  const [billing, setBilling] = useState(null);
  const [invite, setInvite] = useState({ email: "", store_id: "", role: "store_manager" });
  const [inviteMsg, setInviteMsg] = useState("");
  const toast = useToast();
  const canWrite = isOrgAdmin(role);

  async function reload() {
    const data = await endpoints.stores(org.id);
    dispatch(setStores(data.stores || []));
    setBilling(data.billing || null);
  }

  useEffect(() => {
    if (org?.id) reload().catch((err) => setError(err.message));
  }, [org?.id]);

  useEffect(() => {
    if (!invite.store_id && stores[0]?.id) {
      setInvite((prev) => ({ ...prev, store_id: String(stores[0].id) }));
    }
  }, [stores, invite.store_id]);

  async function create(event) {
    event.preventDefault();
    setError("");
    try {
      const created = await endpoints.createStore(org.id, {
        name,
        address,
        phone,
        pos_system: pos,
      });
      setName("");
      setAddress("");
      setPhone("");
      await reload();
      if (created.billing) setBilling(created.billing);
      if (created.store?.id) navigate(`/stores/${created.store.id}/billing`);
      toast.push("Store added. Activate billing to unlock uploads.", "success");
    } catch (err) {
      setError(err.message);
    }
  }

  async function sendInvite(event) {
    event.preventDefault();
    setError("");
    setInviteMsg("");
    try {
      const data = await endpoints.invite(org.id, {
        email: invite.email,
        store_id: Number(invite.store_id),
        role: invite.role,
      });
      setInviteMsg(data.invite?.invite_url ? `Invite sent. ${data.invite.invite_url}` : "Invite sent.");
      toast.push("Invite sent.", "success");
      setInvite((prev) => ({ ...prev, email: "" }));
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Account"
        title="My Stores"
        body={billing?.message || `${stores.filter((s) => s.active).length} stores × $100/mo`}
      />
      {canWrite ? (
        <Card>
          <h2 className="section-title">Add a store</h2>
          <form onSubmit={create} className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Store name" />
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Location" />
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Contact" />
            <select value={pos} onChange={(e) => setPos(e.target.value)}>
              <option value="modisoft">Modisoft</option>
              <option value="square">Square</option>
              <option value="toast">Toast</option>
              <option value="csv">CSV only</option>
            </select>
            <Button type="submit" className="sm:w-auto">Add store</Button>
          </form>
        </Card>
      ) : null}
      {canWrite ? (
        <Card>
          <h2 className="section-title">Invite to a store</h2>
          <p className="caption mt-1">Managers see only the store you assign. Accountants cannot upload.</p>
          <form onSubmit={sendInvite} className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <input
              required
              type="email"
              value={invite.email}
              onChange={(e) => setInvite({ ...invite, email: e.target.value })}
              placeholder="Store manager email"
            />
            <select value={invite.store_id} onChange={(e) => setInvite({ ...invite, store_id: e.target.value })}>
              {stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name}
                </option>
              ))}
            </select>
            <select value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })}>
              <option value="store_manager">Store manager</option>
              <option value="accountant">Accountant</option>
            </select>
            <Button type="submit" variant="secondary" className="sm:w-auto">
              Invite manager
            </Button>
          </form>
        </Card>
      ) : null}
      {error ? <p className="field-error">{error}</p> : null}
      {inviteMsg ? <p className="break-all text-sm text-success">{inviteMsg}</p> : null}
      {stores.length === 0 ? (
        <EmptyState
          title="No stores yet"
          body="Add your first location, then activate billing to start scanning invoices."
          actionLabel="Start with your first store"
        />
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table min-w-full">
            <thead>
              <tr>
                <th>Name</th>
                <th>Location</th>
                <th>Access</th>
                <th>Invoices</th>
                <th>Status</th>
                <th>Subscription</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {stores.map((store) => (
                <tr key={store.id}>
                  <td className="max-w-[200px] truncate font-medium" title={store.name}>
                    <Link to={`/app/stores/${store.id}`} className="hover:underline">
                      {store.name}
                    </Link>
                  </td>
                  <td className="max-w-[200px] truncate" title={store.address || ""}>
                    {store.address || "—"}
                  </td>
                  <td className="caption">
                    {canWrite ? "Owner — all stores" : "Assigned store only"}
                  </td>
                  <td className="tabular-nums">{store.invoice_count ?? 0}</td>
                  <td>
                    <Badge tone={store.active ? "success" : "neutral"}>{store.active ? "Active" : "Inactive"}</Badge>
                  </td>
                  <td>
                    <Badge tone={store.subscription_status === "active" ? "success" : "pending"}>
                      {store.subscription_status === "active" ? "Active" : store.subscription_status || "Inactive"}
                    </Badge>
                  </td>
                  <td className="text-right">
                    <div className="btn-row flex justify-end gap-2">
                      {canWrite ? (
                        store.subscription_status !== "active" ? (
                          <Button to={`/stores/${store.id}/billing`} className="sm:w-auto">
                            Activate this store
                          </Button>
                        ) : (
                          <Button to={`/stores/${store.id}/billing`} variant="ghost" className="sm:w-auto">
                            Billing
                          </Button>
                        )
                      ) : null}
                      {canWrite && store.active ? (
                        <Button
                          variant="destructive"
                          className="sm:w-auto"
                          onClick={async () => {
                            await endpoints.deactivateStore(org.id, store.id);
                            await reload();
                          }}
                        >
                          Remove store
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
