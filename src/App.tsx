import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowDownWideNarrow, ArrowLeft, ArrowRight, Bell, Check, ChevronDown, ChevronLeft, ChevronRight,
  CircleHelp, Cloud, Download, Ellipsis, ExternalLink, FileImage, FolderHeart, Grid2X2,
  Filter, HardDrive, Heart, Image, Images, LayoutDashboard, LogOut, Mail, Menu, Minus, Moon, MoreHorizontal,
  Pencil, Plus, RotateCcw, Search, Settings, Share2, Shield, Sun, Trash2, Upload, UserRound, X, ZoomIn, ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";

type User = { id: string; email: string; name: string; createdAt: string; avatarUrl?: string | null; avatarPhotoId?: string | null };
type Photo = {
  id: string; originalName: string; title: string; description: string; tags: string[]; size: number;
  mimeType: string; uploadedAt: string; favorite: boolean; deletedAt: string | null; imageUrl: string;
};
type Album = { id: string; name: string; photoIds: string[]; createdAt: string; private: boolean; photos: Photo[]; cover: Photo | null };
type Share = { token: string; url: string; expiresAt: number | null; allowDownload: boolean; photo: Photo; createdAt: string };
type Page = "dashboard" | "photos" | "albums" | "favorites" | "shared" | "trash" | "storage" | "profile" | "settings";
type Notice = { id: number; text: string; kind: "success" | "error" };

const API_BASE_URL = import.meta.env.VITE_API_URL?.replace(/\/+$/, "") ?? "";
const apiUrl = (url: string) => `${API_BASE_URL}${url}`;

class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(url), { credentials: "include", ...init, headers: { ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }), ...init?.headers } });
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new ApiError(body.error ?? "Something went wrong. Please try again.", response.status);
  return body;
}

const formatBytes = (bytes: number) => {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index > 1 ? 1 : 0)} ${units[index]}`;
};
const formatDate = (date: string) => new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const displayError = (error: unknown) => error instanceof Error ? error.message : "Something went wrong. Please try again.";

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authPage, setAuthPage] = useState<"welcome" | "login" | "register" | "forgot">("welcome");
  const [publicMode, setPublicMode] = useState(location.pathname === "/community");
  const [resetToken, setResetToken] = useState(new URLSearchParams(location.search).get("reset"));
  const [page, setPage] = useState<Page>("dashboard");
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [shares, setShares] = useState<Share[]>([]);
  const [storage, setStorage] = useState({ used: 0, limit: 5 * 1024 ** 3, photoCount: 0, trashCount: 0 });
  const [uploadOpen, setUploadOpen] = useState(false);
  const [viewer, setViewer] = useState<Photo | null>(null);
  const [details, setDetails] = useState<Photo | null>(null);
  const [shareTarget, setShareTarget] = useState<Photo | null>(null);
  const [activeAlbum, setActiveAlbum] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("newest");
  const [dateFilter, setDateFilter] = useState("all");
  const [compact, setCompact] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [notifications, setNotifications] = useState<Notice[]>([]);
  const [theme, setTheme] = useState(localStorage.getItem("pixora-theme") ?? "dark");

  const notify = useCallback((text: string, kind: Notice["kind"] = "success") => {
    const id = Date.now() + Math.random();
    setNotifications((list) => [...list, { id, text, kind }]);
    window.setTimeout(() => setNotifications((list) => list.filter((item) => item.id !== id)), 4200);
  }, []);

  const refresh = useCallback(async () => {
    const [photoResult, albumResult, storageResult, shareResult] = await Promise.all([
      api<{ photos: Photo[] }>("/api/photos"),
      api<{ albums: Album[] }>("/api/albums"),
      api<typeof storage>("/api/storage"),
      api<{ shares: Share[] }>("/api/shares"),
    ]);
    setPhotos(photoResult.photos);
    setAlbums(albumResult.albums);
    setStorage(storageResult);
    setShares(shareResult.shares);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("pixora-theme", theme);
  }, [theme]);

  useEffect(() => {
    const syncRoute = () => setPublicMode(location.pathname === "/community");
    window.addEventListener("popstate", syncRoute);
    return () => window.removeEventListener("popstate", syncRoute);
  }, []);

  useEffect(() => {
    let active = true;
    api<{ user: User }>("/api/auth/me")
      .then(async ({ user: current }) => { setUser(current); await refresh(); })
      .catch((error) => {
        setUser(null);
        if (!(error instanceof ApiError && error.status === 401)) notify(displayError(error), "error");
      })
      .finally(() => { if (active) setAuthLoading(false); });
    return () => { active = false; };
  }, [refresh, notify]);

  const signIn = async (endpoint: string, data: object) => {
    const result = await api<{ user: User }>(endpoint, { method: "POST", body: JSON.stringify(data) });
    setUser(result.user);
    setPublicMode(false);
    setAuthPage("welcome");
    setResetToken(null);
    history.replaceState(null, "", "/");
    await refresh();
  };
  const signOut = async () => {
    try { await api("/api/auth/logout", { method: "POST" }); }
    catch (error) { notify(displayError(error), "error"); }
    setUser(null); setPhotos([]); setAlbums([]); setShares([]); setPage("dashboard");
  };

  const goTo = (next: Page) => { setPage(next); setActiveAlbum(null); setSelected([]); setSearch(""); setDateFilter("all"); };
  const openCommunity = () => { history.pushState(null, "", "/community"); setPublicMode(true); };
  const openAccount = (mode: "login" | "register") => {
    if (user) {
      history.pushState(null, "", "/");
      setPublicMode(false);
    } else setAuthPage(mode);
  };
  const filteredPhotos = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = photos.filter((photo) => {
      if (page === "trash") return Boolean(photo.deletedAt);
      if (photo.deletedAt) return false;
      if (page === "favorites" && !photo.favorite) return false;
      if (activeAlbum && !albums.find((album) => album.id === activeAlbum)?.photoIds.includes(photo.id)) return false;
      if (dateFilter !== "all") {
        const start = new Date();
        if (dateFilter === "today") start.setHours(0, 0, 0, 0);
        else start.setDate(start.getDate() - Number(dateFilter));
        if (new Date(photo.uploadedAt) < start) return false;
      }
      return !query || [photo.title, photo.originalName, photo.description, ...photo.tags].join(" ").toLowerCase().includes(query);
    });
    return list.sort((a, b) => sort === "oldest" ? +new Date(a.uploadedAt) - +new Date(b.uploadedAt) : sort === "name" ? a.title.localeCompare(b.title) : +new Date(b.uploadedAt) - +new Date(a.uploadedAt));
  }, [photos, page, search, sort, dateFilter, activeAlbum, albums]);

  const toggleFavorite = async (photo: Photo) => {
    try {
      const { photo: updated } = await api<{ photo: Photo }>(`/api/photos/${photo.id}`, { method: "PATCH", body: JSON.stringify({ favorite: !photo.favorite }) });
      setPhotos((items) => items.map((item) => item.id === photo.id ? updated : item));
      setViewer((item) => item?.id === photo.id ? updated : item);
      notify(updated.favorite ? "Added to favourites" : "Removed from favourites");
    } catch (error) { notify(displayError(error), "error"); }
  };
  const deletePhoto = async (photo: Photo, permanently = false) => {
    if (permanently && !window.confirm("Permanently delete this photo? This can't be undone.")) return;
    try {
      await api(`/api/photos/${photo.id}${permanently ? "?permanent=true" : ""}`, { method: "DELETE" });
      setViewer(null); setDetails(null); setSelected((items) => items.filter((id) => id !== photo.id));
      await refresh(); notify(permanently ? "Photo permanently deleted" : "Moved to Recently Deleted");
    } catch (error) { notify(displayError(error), "error"); }
  };
  const restorePhoto = async (photo: Photo) => {
    try { await api(`/api/photos/${photo.id}/restore`, { method: "POST" }); await refresh(); notify("Photo restored"); }
    catch (error) { notify(displayError(error), "error"); }
  };
  const sharePhoto = async (photo: Photo, expiresInHours: number | undefined, allowDownload: boolean) => {
    try {
      const { share } = await api<{ share: Share }>(`/api/photos/${photo.id}/share`, { method: "POST", body: JSON.stringify({ expiresInHours, allowDownload }) });
      await refresh();
      setShareTarget(null);
      try {
        await navigator.clipboard.writeText(share.url);
        notify(`Private share link copied${expiresInHours ? ` · expires in ${expiresInHours === 1 ? "1 hour" : expiresInHours === 24 ? "1 day" : `${expiresInHours / 24} days`}` : ""}`);
      } catch {
        notify("Your share link was created, but clipboard access is unavailable.", "error");
      }
    } catch (error) { notify(displayError(error), "error"); }
  };
  const savePhoto = async (photo: Photo) => {
    try {
      const response = await fetch(apiUrl(photo.imageUrl), { credentials: "include" });
      if (!response.ok) throw new Error("Unable to download this photo.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = photo.originalName; anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) { notify(displayError(error), "error"); }
  };
  const bulkAction = async (action: "favorite" | "delete") => {
    try {
      if (action === "delete" && !window.confirm(`Move ${selected.length} photos to Recently Deleted?`)) return;
      await Promise.all(selected.map((id) => api(`/api/photos/${id}${action === "delete" ? "" : ""}`, {
        method: action === "delete" ? "DELETE" : "PATCH",
        body: action === "favorite" ? JSON.stringify({ favorite: true }) : undefined,
      })));
      setSelected([]); await refresh(); notify(action === "delete" ? "Photos moved to Recently Deleted" : "Photos added to favourites");
    } catch (error) { notify(displayError(error), "error"); }
  };
  const toggleSelected = (id: string) => setSelected((items) => items.includes(id) ? items.filter((item) => item !== id) : [...items, id]);
  const removeFromAlbum = async (photo: Photo) => {
    if (!activeAlbum) return;
    try {
      await api(`/api/albums/${activeAlbum}`, { method: "PATCH", body: JSON.stringify({ action: "remove", photoId: photo.id }) });
      await refresh(); notify("Removed from album");
    } catch (error) { notify(displayError(error), "error"); }
  };

  if (authLoading) return <div className="boot-screen"><div className="brand-mark">P</div><span>Opening your universe...</span></div>;
  if (resetToken) return <AuthPage mode="reset" resetToken={resetToken} onSubmit={signIn} onBack={() => { setResetToken(null); history.replaceState(null, "", "/"); setAuthPage("login"); }} notify={notify} />;
  if (publicMode || !user) return authPage === "welcome" || user
    ? <PublicGallery onSignIn={() => openAccount("login")} onRegister={() => openAccount("register")} notify={notify} />
    : <AuthPage mode={authPage} setMode={setAuthPage} onSubmit={signIn} notify={notify} onPublicGallery={() => { history.pushState(null, "", "/community"); setPublicMode(true); }} />;

  const title = activeAlbum ? albums.find((album) => album.id === activeAlbum)?.name ?? "Album" : pageLabel(page);
  const recent = photos.filter((photo) => !photo.deletedAt).slice().sort((a, b) => +new Date(b.uploadedAt) - +new Date(a.uploadedAt));
  const gallery = (items: Photo[], emptyTitle: string, emptyBody: string, showUpload = false) => (
    items.length ? <PhotoGrid photos={items} compact={compact} selected={selected} toggleSelected={toggleSelected} open={(photo) => setViewer(photo)} favorite={toggleFavorite} details={setDetails} trash={page === "trash"} restore={restorePhoto} permanentlyDelete={(photo) => deletePhoto(photo, true)} removeFromAlbum={activeAlbum ? removeFromAlbum : undefined} /> :
      <EmptyState title={emptyTitle} body={emptyBody} action={showUpload ? <button className="button button-primary" onClick={() => setUploadOpen(true)}><Upload size={16} /> Upload photos</button> : undefined} />
  );
  const content = () => {
    if (page === "dashboard") return <Dashboard user={user} photos={photos} albums={albums} storage={storage} recent={recent} open={setViewer} upload={() => setUploadOpen(true)} goTo={goTo} />;
    if (page === "photos" || page === "favorites" || page === "trash") {
      return <>
        <div className="gallery-toolbar">
          <div className="result-count">{page === "trash" ? "Your deleted photos are kept for 30 days." : `${filteredPhotos.length} ${filteredPhotos.length === 1 ? "photo" : "photos"} in your collection`}</div>
          <div className="toolbar-actions">
            {selected.length > 0 && page !== "trash" && <><span className="selection-count">{selected.length} selected</span><button className="icon-button" aria-label="Favourite selected" onClick={() => bulkAction("favorite")}><Heart size={17} /></button><button className="icon-button danger-quiet" aria-label="Delete selected" onClick={() => bulkAction("delete")}><Trash2 size={17} /></button><button className="icon-button" aria-label="Clear selection" onClick={() => setSelected([])}><X size={17} /></button></>}
            <label className="select-wrap"><ArrowDownWideNarrow size={15} /><select value={sort} onChange={(event) => setSort(event.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="name">Name</option></select><ChevronDown size={14} /></label>
            <label className="select-wrap date-filter"><Filter size={14} /><select value={dateFilter} onChange={(event) => setDateFilter(event.target.value)}><option value="all">Any date</option><option value="today">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="365">Last year</option></select><ChevronDown size={14} /></label>
            <button className={`icon-button ${compact ? "selected" : ""}`} aria-label="Toggle compact view" onClick={() => setCompact(!compact)}><Grid2X2 size={17} /></button>
            {page !== "trash" && <button className="button button-primary button-small" onClick={() => setUploadOpen(true)}><Upload size={15} /> Upload</button>}
          </div>
        </div>
        {page === "trash" && <div className="callout"><CircleHelp size={17} /> Photos are permanently deleted 30 days after they were moved here.</div>}
        {gallery(filteredPhotos, search ? "No photos match that search" : page === "favorites" ? "Your favourites live here" : page === "trash" ? "Nothing in Recently Deleted" : "Your photo story starts here", search ? "Try a different title, tag, or keyword." : page === "favorites" ? "Tap the heart on a photo to keep it close." : page === "trash" ? "Deleted photos will appear here for 30 days." : "Bring your favorite moments together in one beautiful place.", page === "photos")}
      </>;
    }
    if (page === "albums") return <AlbumsPage albums={albums} photos={photos.filter((photo) => !photo.deletedAt)} active={activeAlbum} setActive={setActiveAlbum} create={async (name) => {
      try { await api("/api/albums", { method: "POST", body: JSON.stringify({ name }) }); await refresh(); notify(`“${name}” created`); }
      catch (error) { notify(displayError(error), "error"); }
    }} update={async (album, method, body) => {
      try {
        await api(`/api/albums/${album.id}`, { method, body: body ? JSON.stringify(body) : undefined });
        await refresh(); notify(method === "DELETE" ? "Album deleted" : "Album updated");
      } catch (error) { notify(displayError(error), "error"); }
    }} addToAlbum={async (album, photoId) => {
      try { await api(`/api/albums/${album.id}`, { method: "PATCH", body: JSON.stringify({ action: "add", photoId }) }); await refresh(); notify("Added to album"); }
      catch (error) { notify(displayError(error), "error"); }
    }} gallery={(items) => gallery(items, "This album is waiting for a story", "Add photos from your library to make it yours.", true)} />;
    if (page === "shared") return <SharedPage shares={shares} notify={notify} revoke={async (share) => {
      if (!window.confirm("Revoke this share link? Anyone with it will lose access.")) return;
      try { await api(`/api/shares/${share.token}`, { method: "DELETE" }); await refresh(); notify("Share link revoked"); }
      catch (error) { notify(displayError(error), "error"); }
    }} />;
    if (page === "storage") return <StoragePage storage={storage} />;
    if (page === "profile") return <ProfilePage user={user} photos={photos.filter((photo) => !photo.deletedAt)} save={async (name, avatarPhotoId) => {
      try { const result = await api<{ user: User }>("/api/profile", { method: "PATCH", body: JSON.stringify({ name, avatarPhotoId }) }); setUser(result.user); notify("Profile updated"); }
      catch (error) { notify(displayError(error), "error"); }
    }} />;
    return <SettingsPage notify={notify} />;
  };

  return (
    <div className="app-shell">
      <Sidebar page={page} goTo={goTo} user={user} storage={storage} signOut={signOut} openCommunity={openCommunity} />
      <div className="main-column">
        <Topbar user={user} search={search} setSearch={setSearch} openUpload={() => setUploadOpen(true)} theme={theme} toggleTheme={() => setTheme(theme === "dark" ? "light" : "dark")} goTo={goTo} signOut={signOut} openCommunity={openCommunity} />
        <main className="page-content">
          {page !== "dashboard" && <div className="page-heading"><div><p className="eyebrow">{activeAlbum ? "YOUR COLLECTION" : page === "photos" ? "YOUR LIBRARY" : "PIXORA SPACE"}</p><h1>{title}</h1></div>
            {page === "photos" && <p className="heading-note">A home for the moments worth keeping.</p>}
          </div>}
          <AnimatePresence mode="wait"><motion.div key={`${page}-${activeAlbum ?? ""}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.18 }}>{content()}</motion.div></AnimatePresence>
        </main>
      </div>
      <AnimatePresence>{uploadOpen && <UploadDialog close={() => setUploadOpen(false)} complete={async (files) => {
        await refresh(); setPage("photos"); setActiveAlbum(null); notify(`${files} ${files === 1 ? "photo" : "photos"} added to your library`);
      }} notify={notify} />}</AnimatePresence>
      <AnimatePresence>{viewer && <PhotoViewer photo={viewer} photos={filteredPhotos.length ? filteredPhotos : recent} close={() => setViewer(null)} onPhoto={setViewer} favorite={toggleFavorite} remove={(photo) => deletePhoto(photo, page === "trash")} share={() => setShareTarget(viewer)} download={savePhoto} details={() => setDetails(viewer)} trash={page === "trash"} />}</AnimatePresence>
      <AnimatePresence>{shareTarget && <ShareDialog photo={shareTarget} close={() => setShareTarget(null)} create={sharePhoto} />}</AnimatePresence>
      <AnimatePresence>{details && <PhotoDetails photo={details} albums={albums} update={async (updates) => {
        try { const { photo } = await api<{ photo: Photo }>(`/api/photos/${details.id}`, { method: "PATCH", body: JSON.stringify(updates) }); setPhotos((items) => items.map((item) => item.id === photo.id ? photo : item)); setDetails(photo); setViewer(photo); notify("Photo details saved"); }
        catch (error) { notify(displayError(error), "error"); }
      }} addToAlbum={async (album, photoId) => {
        try { await api(`/api/albums/${album.id}`, { method: "PATCH", body: JSON.stringify({ action: "add", photoId }) }); await refresh(); notify(`Added to ${album.name}`); }
        catch (error) { notify(displayError(error), "error"); }
      }} close={() => setDetails(null)} />}</AnimatePresence>
      <div className="toast-stack" aria-live="polite">{notifications.map((notice) => <motion.div key={notice.id} initial={{ opacity: 0, y: 12, scale: .96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8 }} className={`toast ${notice.kind}`}><span className="toast-check">{notice.kind === "success" ? <Check size={15} /> : <X size={15} />}</span>{notice.text}</motion.div>)}</div>
    </div>
  );
}

function pageLabel(page: Page) {
  return ({ dashboard: "Overview", photos: "My photos", albums: "Albums", favorites: "Favourites", shared: "Shared links", trash: "Recently deleted", storage: "Storage", profile: "Your profile", settings: "Settings" })[page];
}

function PublicGallery({ onSignIn, onRegister, notify }: { onSignIn: () => void; onRegister: () => void; notify: (message: string, kind?: Notice["kind"]) => void }) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("newest");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const fetchPhotos = useCallback(async () => {
    const result = await api<{ photos: Photo[] }>("/api/public/photos");
    setPhotos(result.photos);
  }, []);
  useEffect(() => {
    fetchPhotos().catch((error) => notify(displayError(error), "error")).finally(() => setLoading(false));
  }, [fetchPhotos, notify]);
  const visiblePhotos = useMemo(() => {
    const term = query.trim().toLowerCase();
    return photos.filter((photo) => !term || [photo.title, photo.originalName, photo.description, ...photo.tags].join(" ").toLowerCase().includes(term))
      .sort((a, b) => sort === "oldest" ? +new Date(a.uploadedAt) - +new Date(b.uploadedAt) : sort === "name" ? a.title.localeCompare(b.title) : +new Date(b.uploadedAt) - +new Date(a.uploadedAt));
  }, [photos, query, sort]);
  return <div className="public-site">
    <header className="public-nav"><Brand /><div className="public-nav-actions"><button className="public-signin" onClick={onSignIn}>Sign in</button><button className="button button-primary button-small" onClick={onRegister}>Create account <ArrowRight size={14} /></button></div></header>
    <main>
      <section className="public-hero"><div className="public-hero-copy"><p className="eyebrow"><span className="welcome-star">✳</span> A COMMUNITY PHOTO UNIVERSE</p><h1>Little moments.<br /><span>Shared with the world.</span></h1><p>A public gallery of life's beautiful details. Explore the collection, or add a photo of your own.</p><div className="public-hero-actions"><button className="button button-primary" onClick={() => setUploadOpen(true)}><Upload size={16} /> Share a photo</button><span><Images size={15} /> {photos.length.toLocaleString()} {photos.length === 1 ? "moment" : "moments"} and counting</span></div></div><div className="public-hero-art"><div className="public-art-backdrop" /><div className="public-art-photo public-art-one" /><div className="public-art-photo public-art-two" /><div className="public-art-photo public-art-three" /><span className="public-art-note">A LITTLE PIECE OF EVERYWHERE <span>✦</span></span></div></section>
      <section className="public-gallery-section"><div className="public-section-heading"><div><p className="eyebrow">THE COMMUNITY COLLECTION</p><h2>Moments, from everywhere.</h2><p>Every photo here is public and visible to anyone.</p></div><button className="button button-primary button-small public-upload-small" onClick={() => setUploadOpen(true)}><Plus size={15} /> Add your photo</button></div>
        <div className="public-gallery-tools"><label className="public-search"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a moment..." /></label><label className="public-sort"><ArrowDownWideNarrow size={14} /><select value={sort} onChange={(event) => setSort(event.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="name">Name</option></select><ChevronDown size={14} /></label><span className="public-count">{visiblePhotos.length} {visiblePhotos.length === 1 ? "photo" : "photos"}</span></div>
        {loading ? <div className="public-loading"><span className="spinner" /> Gathering the moments...</div> : visiblePhotos.length ? <div className="public-photo-grid">{visiblePhotos.map((photo, index) => <button className="public-photo-card" key={photo.id} onClick={() => setViewerIndex(index)}><img src={apiUrl(photo.imageUrl)} alt={photo.title} loading="lazy" /><span className="public-photo-shade" /><span className="public-photo-info"><b>{photo.title}</b><small>{formatDate(photo.uploadedAt)}</small></span></button>)}</div> : <EmptyState title={query ? "No moments found" : "The first moment is yours"} body={query ? "Try another search to explore the collection." : "Share a photo and let the world see it. Every upload is visible to everyone."} action={!query ? <button className="button button-primary" onClick={() => setUploadOpen(true)}><Upload size={16} /> Upload a photo</button> : undefined} />}
      </section>
    </main>
    <footer className="public-footer"><Brand small /><span>A shared universe of little things.</span><button className="text-button" onClick={onRegister}>Create your private space <ArrowRight size={14} /></button></footer>
    <AnimatePresence>{uploadOpen && <UploadDialog publicMode close={() => setUploadOpen(false)} notify={notify} complete={async (count) => { await fetchPhotos(); notify(`${count} ${count === 1 ? "photo" : "photos"} added to the public gallery`); }} />}</AnimatePresence>
    <AnimatePresence>{viewerIndex !== null && visiblePhotos[viewerIndex] && <PublicPhotoViewer photos={visiblePhotos} index={viewerIndex} setIndex={setViewerIndex} close={() => setViewerIndex(null)} />}</AnimatePresence>
  </div>;
}

function PublicPhotoViewer({ photos, index, setIndex, close }: { photos: Photo[]; index: number; setIndex: (index: number) => void; close: () => void }) {
  const photo = photos[index];
  const move = useCallback((delta: number) => setIndex((index + delta + photos.length) % photos.length), [index, photos.length, setIndex]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
      if (event.key === "ArrowRight") move(1);
      if (event.key === "ArrowLeft") move(-1);
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [close, move]);
  return <motion.div className="viewer-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close}><section className="viewer-modal public-viewer" onClick={(event) => event.stopPropagation()}>
    <div className="viewer-topbar"><div className="viewer-photo-name"><span>{photo.title}</span><small>{index + 1} of {photos.length} · {formatDate(photo.uploadedAt)}</small></div><div className="viewer-tools"><a className="viewer-tool" href={`${apiUrl(photo.imageUrl)}?download=true`} title="Download photo"><Download size={18} /></a><button className="viewer-tool viewer-close" onClick={close} title="Close"><X size={20} /></button></div></div>
    <div className="viewer-stage"><button className="viewer-arrow previous" onClick={() => move(-1)} aria-label="Previous photo"><ChevronLeft size={25} /></button><img src={apiUrl(photo.imageUrl)} alt={photo.title} /><button className="viewer-arrow next" onClick={() => move(1)} aria-label="Next photo"><ChevronRight size={25} /></button></div>
    <div className="viewer-bottom"><span><strong>{photo.title}</strong>{photo.description && <span> · {photo.description}</span>}</span><span>{formatBytes(photo.size)} · Publicly shared</span></div>
  </section></motion.div>;
}

function AuthPage({ mode, setMode, onSubmit, onBack, notify, resetToken, onPublicGallery }: {
  mode: "welcome" | "login" | "register" | "forgot" | "reset";
  setMode?: (mode: "welcome" | "login" | "register" | "forgot") => void;
  resetToken?: string;
  onPublicGallery?: () => void;
  onSubmit: (endpoint: string, data: object) => Promise<void>;
  onBack?: () => void;
  notify: (message: string, kind?: Notice["kind"]) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setLoading(true); setError("");
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    const endpoint = mode === "register" ? "/api/auth/register" : mode === "forgot" ? "/api/auth/forgot-password" : mode === "reset" ? "/api/auth/reset-password" : "/api/auth/login";
    try {
      if (mode === "forgot") {
        const result = await api<{ message: string }>(endpoint, { method: "POST", body: JSON.stringify(values) });
        notify(result.message); setMode?.("login");
      } else if (mode === "reset") {
        await api(endpoint, { method: "POST", body: JSON.stringify({ ...values, token: resetToken }) });
        notify("Password updated. Sign in with your new password.");
        onBack?.();
      } else await onSubmit(endpoint, values);
    } catch (reason) { setError(displayError(reason)); }
    finally { setLoading(false); }
  };
  const authHeading = mode === "login" ? ["Welcome back", "Pick up right where your memories left off."] : mode === "register" ? ["Make room for wonder.", "A quieter, more beautiful home for every photo."] : mode === "forgot" ? ["Let's get you back in.", "We'll send a password reset link to your inbox."] : mode === "reset" ? ["Set a new password.", "Choose something strong that you'll remember."] : ["Your life, beautifully collected.", "A personal photo universe for the moments that matter."];
  if (mode === "welcome") return (
    <div className="auth-page">
      <div className="auth-art"><div className="art-glow" /><div className="art-photos"><div className="art-photo art-one" /><div className="art-photo art-two" /><div className="art-photo art-three" /><div className="art-photo art-four" /></div><div className="art-caption"><span className="art-dot" /> MADE FOR YOUR MOMENTS</div></div>
      <div className="auth-side"><Brand /><div className="auth-copy"><p className="eyebrow">YOUR PERSONAL PHOTO UNIVERSE</p><h1>{authHeading[0]}</h1><p className="auth-subtitle">{authHeading[1]}</p><div className="auth-actions"><button className="button button-primary button-wide" onClick={() => setMode?.("register")}>Create your free account <ArrowRight size={17} /></button><button className="button button-quiet button-wide" onClick={() => setMode?.("login")}>I already have an account <ArrowRight size={16} /></button></div><div className="auth-foot"><Shield size={14} /> Your photos are private, always.</div></div><p className="auth-copyright">© 2026 PIXORA STUDIO</p></div>
    </div>
  );
  const isRegister = mode === "register";
  return (
    <div className="auth-page auth-form-page">
      <div className="auth-art"><div className="art-glow" /><div className="art-photos"><div className="art-photo art-one" /><div className="art-photo art-two" /><div className="art-photo art-three" /><div className="art-photo art-four" /></div><div className="art-caption"><span className="art-dot" /> MADE FOR YOUR MOMENTS</div></div>
      <div className="auth-side"><Brand /><div className="auth-copy">
        <p className="eyebrow">{mode === "register" ? "A SPACE THAT'S YOURS" : mode === "forgot" || mode === "reset" ? "ACCOUNT RECOVERY" : "GOOD TO SEE YOU"}</p>
        <h1>{authHeading[0]}</h1><p className="auth-subtitle">{authHeading[1]}</p>
        <form className="auth-form" onSubmit={submit}>
          {isRegister && <label>Your name<input name="name" autoComplete="name" placeholder="How should we call you?" required maxLength={80} /></label>}
          {mode !== "reset" && <label>Email address<input name="email" type="email" autoComplete="email" placeholder="you@example.com" required /></label>}
          {mode !== "forgot" && <label>{mode === "reset" ? "New password" : "Password"}<input name="password" type="password" autoComplete={isRegister || mode === "reset" ? "new-password" : "current-password"} placeholder="At least 10 characters" required minLength={10} maxLength={128} /></label>}
          {error && <div className="form-error">{error}</div>}
          <button className="button button-primary button-wide" disabled={loading}>{loading ? <span className="spinner" /> : mode === "register" ? <>Create account <ArrowRight size={17} /></> : mode === "forgot" ? <>Send reset link <Mail size={17} /></> : mode === "reset" ? <>Update password <Check size={17} /></> : <>Sign in <ArrowRight size={17} /></>}</button>
        </form>
        {mode === "login" && <button className="text-button forgot-link" onClick={() => setMode?.("forgot")}>Forgot password?</button>}
        {mode !== "reset" && <p className="auth-switch">{mode === "register" ? "Already have an account?" : mode === "forgot" ? "Remembered it?" : "New to PIXORA?"} <button className="text-button" onClick={() => setMode?.(mode === "register" ? "login" : "register")}>{mode === "register" || mode === "forgot" ? "Sign in" : "Create an account"}</button></p>}
        {onPublicGallery && <button className="text-button auth-switch" onClick={onPublicGallery}><ArrowLeft size={14} /> Browse the public gallery</button>}
        {mode === "reset" && <button className="text-button auth-switch" onClick={onBack}>Back to sign in</button>}
      </div><p className="auth-copyright">© 2026 PIXORA STUDIO</p></div>
    </div>
  );
}

function Brand({ small = false }: { small?: boolean }) {
  return <div className={`brand ${small ? "brand-small" : ""}`}><div className="brand-mark">P</div><span>PIXORA<span className="brand-period">.</span></span></div>;
}

const navItems: { key: Page; label: string; icon: typeof Image; group: string }[] = [
  { key: "dashboard", label: "Overview", icon: LayoutDashboard, group: "SPACE" },
  { key: "photos", label: "My photos", icon: Images, group: "LIBRARY" },
  { key: "albums", label: "Albums", icon: FolderHeart, group: "LIBRARY" },
  { key: "favorites", label: "Favourites", icon: Heart, group: "LIBRARY" },
  { key: "shared", label: "Shared links", icon: Share2, group: "LIBRARY" },
  { key: "trash", label: "Recently deleted", icon: Trash2, group: "MANAGE" },
  { key: "storage", label: "Storage", icon: HardDrive, group: "MANAGE" },
];

function Sidebar({ page, goTo, user, storage, signOut, openCommunity }: { page: Page; goTo: (page: Page) => void; user: User; storage: { used: number; limit: number; photoCount: number }; signOut: () => void; openCommunity: () => void }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const groups = ["SPACE", "LIBRARY", "MANAGE"];
  return <>
    <button className="mobile-menu icon-button" onClick={() => setMobileOpen(true)} aria-label="Open menu"><Menu size={20} /></button>
    <AnimatePresence>{mobileOpen && <motion.div className="mobile-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setMobileOpen(false)} />}</AnimatePresence>
    <aside className={`sidebar ${mobileOpen ? "sidebar-open" : ""}`}>
      <div className="sidebar-brand"><Brand small /><button className="mobile-close icon-button" onClick={() => setMobileOpen(false)} aria-label="Close menu"><X size={18} /></button></div>
      <div className="side-nav">{groups.map((group) => <div className="nav-group" key={group}><p className="nav-group-label">{group}</p>{navItems.filter((item) => item.group === group).map(({ key, label, icon: Icon }) => <button key={key} className={`nav-link ${page === key ? "active" : ""}`} onClick={() => { goTo(key); setMobileOpen(false); }}><Icon size={18} strokeWidth={1.8} /><span>{label}</span>{key === "photos" && <span className="nav-count">{storage.photoCount}</span>}</button>)}</div>)}</div>
      <div className="sidebar-bottom">
        <button className="community-link" onClick={openCommunity}><Images size={16} /> Explore public gallery <ArrowRight size={14} /></button>
        <button className="storage-mini" onClick={() => goTo("storage")}><div className="storage-mini-top"><span><Cloud size={15} /> Your storage</span><span>{Math.max(0, Math.round(storage.used / storage.limit * 100))}%</span></div><div className="storage-meter"><span style={{ width: `${Math.min(100, storage.used / storage.limit * 100)}%` }} /></div><span className="storage-mini-caption">{formatBytes(storage.used)} of {formatBytes(storage.limit)} used</span></button>
        <div className="sidebar-user"><button className="user-chip" onClick={() => goTo("profile")}><Avatar name={user.name} src={user.avatarUrl} /><span className="user-chip-copy"><b>{user.name}</b><small>Personal space</small></span><ChevronDown size={15} /></button><button className="logout-btn" title="Sign out" onClick={signOut}><LogOut size={17} /></button></div>
      </div>
    </aside>
  </>;
}

function Avatar({ name, large = false, src }: { name: string; large?: boolean; src?: string | null }) {
  return <span className={`avatar ${large ? "avatar-large" : ""}`}>{name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}{src && <img src={src} alt="" onError={(event) => { event.currentTarget.style.display = "none"; }} />}</span>;
}

function Topbar({ user, search, setSearch, openUpload, theme, toggleTheme, goTo, signOut, openCommunity }: { user: User; search: string; setSearch: (value: string) => void; openUpload: () => void; theme: string; toggleTheme: () => void; goTo: (page: Page) => void; signOut: () => void; openCommunity: () => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); searchInput.current?.focus(); }
      if (event.key === "Escape" && document.activeElement === searchInput.current) searchInput.current?.blur();
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);
  return <header className="topbar"><div className="topbar-search"><Search size={17} /><input ref={searchInput} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search photos, places, moments..." /><kbd>⌘ K</kbd></div>
    <div className="topbar-actions"><button className="community-top-link" onClick={openCommunity}>Community</button><button className="button button-primary upload-top" onClick={openUpload}><Upload size={16} /> <span>Upload</span></button><button className="icon-button theme-toggle" aria-label="Toggle theme" onClick={toggleTheme}>{theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}</button><div className="profile-menu-wrap"><button className="topbar-avatar" onClick={() => setMenuOpen(!menuOpen)} aria-label="Profile menu"><Avatar name={user.name} src={user.avatarUrl} /><ChevronDown size={14} /></button><AnimatePresence>{menuOpen && <motion.div className="profile-dropdown" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }}><button onClick={() => { goTo("profile"); setMenuOpen(false); }}><UserRound size={16} /> Your profile</button><button onClick={() => { goTo("settings"); setMenuOpen(false); }}><Settings size={16} /> Settings</button><div className="dropdown-divider" /><button onClick={() => { setMenuOpen(false); signOut(); }}><LogOut size={16} /> Sign out</button></motion.div>}</AnimatePresence></div></div>
  </header>;
}

function Dashboard({ user, photos, albums, storage, recent, open, upload, goTo }: {
  user: User; photos: Photo[]; albums: Album[]; storage: { used: number; limit: number; photoCount: number }; recent: Photo[]; open: (photo: Photo) => void; upload: () => void; goTo: (page: Page) => void;
}) {
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const activePhotos = photos.filter((photo) => !photo.deletedAt);
  const featured = recent.slice(0, 3);
  return <div className="dashboard">
    <section className="welcome-panel"><div className="welcome-grain" /><div className="welcome-text"><p className="eyebrow"><span className="welcome-star">✳</span> YOUR PERSONAL PHOTO UNIVERSE</p><h1>{greeting}, {user.name.split(" ")[0]}<span className="welcome-comma">.</span></h1><p>Every moment has a place. Yours is looking lovely.</p><button className="button button-light" onClick={upload}><Upload size={16} /> Add to your universe</button></div><div className="welcome-orbit"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="orbit-core"><Images size={26} /></div><div className="orbit-spark spark-one">✦</div><div className="orbit-spark spark-two">✳</div><div className="orbit-spark spark-three">·</div></div><div className="welcome-counter"><strong>{activePhotos.length.toLocaleString()}</strong><span>moments collected</span></div></section>
    <div className="stats-row"><StatCard icon={<Images size={17} />} label="Total photos" value={activePhotos.length.toLocaleString()} accent="orange" foot="Across your universe" /><StatCard icon={<FolderHeart size={17} />} label="Albums" value={albums.length.toLocaleString()} accent="purple" foot="Personal collections" /><StatCard icon={<HardDrive size={17} />} label="Storage used" value={formatBytes(storage.used)} accent="blue" foot={`${Math.round(storage.used / storage.limit * 100)}% of 5 GB available`} /></div>
    <section className="section-block"><div className="section-heading"><div><p className="eyebrow">FRESH FROM YOUR LIBRARY</p><h2>Recently added</h2></div><button className="text-button view-all" onClick={() => goTo("photos")}>See all photos <ArrowRight size={15} /></button></div>
      {featured.length ? <div className="featured-grid">{featured.map((photo, index) => <button className={`featured-card featured-${index}`} key={photo.id} onClick={() => open(photo)}><img src={apiUrl(photo.imageUrl)} alt={photo.title} loading="lazy" /><div className="featured-shade" /><span className="featured-title">{photo.title}</span><span className="featured-date">{formatDate(photo.uploadedAt)}</span></button>)}</div> : <div className="dashboard-empty"><div className="empty-icon"><Image size={24} /></div><div><h3>Your next favorite moment starts here</h3><p>Upload photos to make this space yours.</p></div><button className="button button-primary button-small" onClick={upload}><Upload size={15} /> Upload photos</button></div>}
    </section>
    <section className="section-block collections-block"><div className="section-heading"><div><p className="eyebrow">A FEW OF YOUR WORLDS</p><h2>Collections</h2></div><button className="text-button view-all" onClick={() => goTo("albums")}>All collections <ArrowRight size={15} /></button></div>
      {albums.length ? <div className="collection-row">{albums.slice(0, 4).map((album) => <button className="collection-card" key={album.id} onClick={() => goTo("albums")}><div className="collection-cover">{album.cover ? <img src={apiUrl(album.cover.imageUrl)} alt="" /> : <div className="cover-empty"><Images size={23} /></div>}<span className="cover-overlay" /></div><span className="collection-name">{album.name}</span><span className="collection-count">{album.photoIds.length} {album.photoIds.length === 1 ? "photo" : "photos"}</span></button>)}</div> : <div className="collection-empty"><span className="empty-icon"><FolderHeart size={23} /></span><span><b>Make your first collection</b><small>Gather photos around a moment, a place, or a feeling.</small></span><button className="button button-subtle button-small" onClick={() => goTo("albums")}><Plus size={15} /> New album</button></div>}
    </section>
  </div>;
}

function StatCard({ icon, label, value, accent, foot }: { icon: ReactNode; label: string; value: string; accent: string; foot: string }) {
  return <div className="stat-card"><div className={`stat-icon ${accent}`}>{icon}</div><span className="stat-label">{label}</span><strong className="stat-value">{value}</strong><span className="stat-foot">{foot}</span></div>;
}

function PhotoGrid({ photos, compact, selected, toggleSelected, open, favorite, details, trash, restore, permanentlyDelete, removeFromAlbum }: {
  photos: Photo[]; compact: boolean; selected: string[]; toggleSelected: (id: string) => void; open: (photo: Photo) => void; favorite: (photo: Photo) => void; details: (photo: Photo) => void;
  trash: boolean; restore: (photo: Photo) => void; permanentlyDelete: (photo: Photo) => void; removeFromAlbum?: (photo: Photo) => void;
}) {
  const [pageSize, setPageSize] = useState(60);
  useEffect(() => setPageSize(60), [photos.length]);
  return <><div className={`photo-grid ${compact ? "photo-grid-compact" : ""}`}>{photos.slice(0, pageSize).map((photo) => <article key={photo.id} className={`photo-card ${selected.includes(photo.id) ? "photo-card-selected" : ""}`} onClick={() => open(photo)}>
    <img src={apiUrl(photo.imageUrl)} alt={photo.title} loading="lazy" />
    <div className="photo-shade" />
    {!trash && <button className={`photo-select ${selected.includes(photo.id) ? "checked" : ""}`} aria-label="Select photo" onClick={(event) => { event.stopPropagation(); toggleSelected(photo.id); }}><Check size={13} /></button>}
    <div className="photo-actions">{trash ? <><button className="photo-action restore-action" aria-label="Restore photo" onClick={(event) => { event.stopPropagation(); restore(photo); }}><RotateCcw size={16} /></button><button className="photo-action permanent-action" aria-label="Permanently delete photo" onClick={(event) => { event.stopPropagation(); permanentlyDelete(photo); }}><Trash2 size={16} /></button></> : <>{removeFromAlbum && <button className="photo-action" aria-label="Remove from album" onClick={(event) => { event.stopPropagation(); removeFromAlbum(photo); }}><Minus size={16} /></button>}<button className={`photo-action ${photo.favorite ? "is-favorite" : ""}`} aria-label={photo.favorite ? "Remove from favourites" : "Add to favourites"} onClick={(event) => { event.stopPropagation(); favorite(photo); }}><Heart size={16} fill={photo.favorite ? "currentColor" : "none"} /></button><button className="photo-action" aria-label="Photo details" onClick={(event) => { event.stopPropagation(); details(photo); }}><Ellipsis size={18} /></button></>}</div>
    <div className="photo-card-info"><strong>{photo.title}</strong><span>{formatDate(photo.uploadedAt)}</span></div>
  </article>)}</div>{photos.length > pageSize && <div className="load-more"><button className="button button-subtle" onClick={() => setPageSize((size) => size + 60)}>Load more photos <ChevronDown size={16} /></button></div>}</>;
}

function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return <div className="empty-state"><div className="empty-orbit"><Image size={26} /></div><h2>{title}</h2><p>{body}</p>{action}</div>;
}

function AlbumsPage({ albums, photos, active, setActive, create, update, addToAlbum, gallery }: {
  albums: Album[]; photos: Photo[]; active: string | null; setActive: (id: string | null) => void; create: (name: string) => void;
  update: (album: Album, method: "PATCH" | "DELETE", body?: object) => void;
  addToAlbum: (album: Album, photoId: string) => void; gallery: (photos: Photo[]) => ReactNode;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [menu, setMenu] = useState<string | null>(null);
  const [addId, setAddId] = useState("");
  const [coverId, setCoverId] = useState("");
  const selectedAlbum = albums.find((album) => album.id === active);
  const createAlbum = (event: FormEvent) => { event.preventDefault(); if (!name.trim()) return; create(name.trim()); setName(""); setCreating(false); };
  if (selectedAlbum) return <div className="album-detail"><button className="back-link" onClick={() => setActive(null)}><ArrowLeft size={16} /> All albums</button><div className="album-detail-heading"><div><p className="eyebrow">PRIVATE COLLECTION</p><h2>{selectedAlbum.name}</h2><p>{selectedAlbum.photoIds.length} photos · Created {formatDate(selectedAlbum.createdAt)}</p></div><div className="album-add-controls"><select aria-label="Set album cover" value={coverId || selectedAlbum.cover?.id || ""} onChange={(event) => { const next = event.target.value || null; setCoverId(next ?? ""); update(selectedAlbum, "PATCH", { coverId: next }); }}><option value="">Choose album cover...</option>{selectedAlbum.photos.map((photo) => <option key={photo.id} value={photo.id}>{photo.title}</option>)}</select><select aria-label="Select a photo to add" value={addId} onChange={(event) => setAddId(event.target.value)}><option value="">Add a photo...</option>{photos.filter((photo) => !selectedAlbum.photoIds.includes(photo.id)).map((photo) => <option key={photo.id} value={photo.id}>{photo.title}</option>)}</select><button className="button button-primary button-small" disabled={!addId} onClick={() => { addToAlbum(selectedAlbum, addId); setAddId(""); }}><Plus size={15} /> Add</button></div></div>{gallery(selectedAlbum.photos)}</div>;
  return <><div className="albums-toolbar"><p className="result-count">{albums.length} private {albums.length === 1 ? "collection" : "collections"}</p><button className="button button-primary button-small" onClick={() => setCreating(true)}><Plus size={16} /> Create album</button></div>
    {creating && <form className="create-album-form" onSubmit={createAlbum}><div className="create-album-icon"><FolderHeart size={19} /></div><input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Give this collection a name..." maxLength={80} /><button className="button button-primary button-small">Create album</button><button type="button" className="icon-button" onClick={() => setCreating(false)} aria-label="Cancel"><X size={16} /></button></form>}
    {albums.length ? <div className="albums-grid">{albums.map((album) => <article className="album-card" key={album.id}><button className="album-cover" onClick={() => setActive(album.id)}>{album.cover ? <img src={apiUrl(album.cover.imageUrl)} alt="" /> : <div className="cover-empty"><Images size={26} /></div>}<span className="album-image-count"><Images size={14} /> {album.photoIds.length}</span></button><div className="album-card-info">{renaming === album.id ? <form onSubmit={(event) => { event.preventDefault(); update(album, "PATCH", { name: renameValue }); setRenaming(null); }}><input value={renameValue} onChange={(event) => setRenameValue(event.target.value)} autoFocus /><button className="text-button">Save</button></form> : <button className="album-name" onClick={() => setActive(album.id)}>{album.name}</button>}<span>{formatDate(album.createdAt)}</span><div className="album-menu-wrap"><button className="icon-button" onClick={() => setMenu(menu === album.id ? null : album.id)} aria-label="Album options"><MoreHorizontal size={19} /></button>{menu === album.id && <div className="album-menu"><button onClick={() => { setRenaming(album.id); setRenameValue(album.name); setMenu(null); }}><Pencil size={14} /> Rename</button><button className="danger-text" onClick={() => { if (window.confirm(`Delete “${album.name}”? Photos in this album won't be deleted.`)) update(album, "DELETE"); setMenu(null); }}><Trash2 size={14} /> Delete album</button></div>}</div></div></article>)}</div> : !creating && <EmptyState title="A collection for every little thing" body="Create an album to bring together photos around a person, a place, or a feeling." action={<button className="button button-primary" onClick={() => setCreating(true)}><Plus size={16} /> Create your first album</button>} />}
  </>;
}

function SharedPage({ shares, revoke, notify }: { shares: Share[]; revoke: (share: Share) => void; notify: (message: string, kind?: Notice["kind"]) => void }) {
  return shares.length ? <><div className="shared-intro"><div className="shared-intro-icon"><Share2 size={19} /></div><div><strong>Only people with the link can see these photos.</strong><p>Links expire automatically when their access period ends.</p></div></div><div className="shared-list">{shares.map((share) => <article className="shared-item" key={share.token}><img src={apiUrl(share.photo.imageUrl)} alt="" /><div className="shared-copy"><strong>{share.photo.title}</strong><span>Created {formatDate(share.createdAt)} · {share.expiresAt ? `Expires ${formatDate(new Date(share.expiresAt).toISOString())}` : "No expiry"}</span><a href={share.url} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Open link</a></div><button className="button button-subtle button-small" onClick={async () => { try { await navigator.clipboard.writeText(share.url); notify("Share link copied"); } catch { notify("Clipboard access is unavailable in this browser.", "error"); } }}><Share2 size={14} /> Copy</button><button className="icon-button danger-quiet" aria-label="Revoke link" onClick={() => revoke(share)}><Trash2 size={16} /></button></article>)}</div></> : <EmptyState title="Sharing, on your terms" body="Create a secure, private link from any photo to share a special moment." action={<span className="sharing-hint"><Share2 size={15} /> Open a photo and choose Share</span>} />;
}

function StoragePage({ storage }: { storage: { used: number; limit: number; photoCount: number; trashCount: number } }) {
  const percentage = Math.min(100, storage.used / storage.limit * 100);
  return <div className="storage-page"><section className="storage-hero"><div className="storage-hero-icon"><Cloud size={22} /></div><p className="eyebrow">YOUR PIXORA PLAN</p><h2>Room for every moment.</h2><p>Your library is private to you and stored on this server.</p><div className="storage-big-number">{formatBytes(storage.used)} <span>of {formatBytes(storage.limit)}</span></div><div className="storage-large-meter"><span style={{ width: `${percentage}%` }} /></div><div className="storage-meter-foot"><span>{percentage.toFixed(1)}% used</span><span>{formatBytes(storage.limit - storage.used)} available</span></div></section><div className="storage-breakdown"><h3>Storage breakdown</h3><div className="breakdown-row"><span><i className="breakdown-dot photos-dot" />Photos</span><span>{storage.photoCount.toLocaleString()} files</span><strong>{formatBytes(storage.used)}</strong></div><div className="breakdown-row"><span><i className="breakdown-dot trash-dot" />Recently deleted</span><span>{storage.trashCount.toLocaleString()} files</span><strong>Included</strong></div></div>  <div className="storage-note"><Shield size={17} /><span><b>Your account stays yours.</b><small>Your account details are private. Photos in the community gallery are public.</small></span></div></div>;
}

function ProfilePage({ user, photos, save }: { user: User; photos: Photo[]; save: (name: string, avatarPhotoId: string | null) => void }) {
  const [name, setName] = useState(user.name);
  const [avatarPhotoId, setAvatarPhotoId] = useState(user.avatarPhotoId ?? "");
  useEffect(() => setName(user.name), [user.name]);
  useEffect(() => setAvatarPhotoId(user.avatarPhotoId ?? ""), [user.avatarPhotoId]);
  return <div className="profile-page"><section className="profile-card"><Avatar name={user.name} large src={user.avatarUrl} /><div><p className="eyebrow">YOUR PIXORA PROFILE</p><h2>{user.name}</h2><span>{user.email}</span></div><div className="profile-badge"><Shield size={14} /> Private account</div></section><form className="settings-card profile-edit" onSubmit={(event) => { event.preventDefault(); save(name, avatarPhotoId || null); }}><div className="settings-card-heading"><div><h3>Personal details</h3><p>Make yourself at home.</p></div></div><label>Display name<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} /></label><label>Profile picture<select value={avatarPhotoId} onChange={(event) => setAvatarPhotoId(event.target.value)}><option value="">Use initials</option>{photos.map((photo) => <option key={photo.id} value={photo.id}>{photo.title}</option>)}</select><small>Choose a photo already in your private library.</small></label><label>Email address<input value={user.email} disabled /><small>Email address changes aren't available yet.</small></label><div className="settings-form-footer"><span>Member since {formatDate(user.createdAt)}</span><button className="button button-primary button-small" disabled={!name.trim() || (name === user.name && avatarPhotoId === (user.avatarPhotoId ?? ""))}>Save changes</button></div></form></div>;
}

function SettingsPage({ notify }: { notify: (message: string, kind?: Notice["kind"]) => void }) {
  const [saving, setSaving] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setSaving(true);
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    const form = event.currentTarget;
    try { await api("/api/profile/password", { method: "PATCH", body: JSON.stringify(data) }); notify("Password changed successfully"); form.reset(); }
    catch (error) { notify(displayError(error), "error"); }
    finally { setSaving(false); }
  };
  return <div className="settings-page"><div className="settings-card"><div className="settings-card-heading"><div className="settings-heading-icon"><Shield size={17} /></div><div><h3>Security</h3><p>Keep your account safe and sound.</p></div></div><form className="password-form" onSubmit={submit}><label>Current password<input type="password" name="currentPassword" autoComplete="current-password" required /></label><label>New password<input type="password" name="newPassword" autoComplete="new-password" minLength={10} maxLength={128} required /><small>Use at least 10 characters.</small></label><button className="button button-primary button-small" disabled={saving}>{saving ? "Updating..." : "Update password"}</button></form></div><div className="settings-card"><div className="settings-card-heading"><div className="settings-heading-icon"><Bell size={17} /></div><div><h3>Your experience</h3><p>Small details, just the way you like them.</p></div></div><div className="setting-row"><span><b>Interface theme</b><small>Choose between a dark and light canvas.</small></span><span className="setting-value">Use the theme button in the top bar</span></div></div><div className="settings-card help-card"><div className="settings-heading-icon"><CircleHelp size={17} /></div><div><h3>Need a hand?</h3><p>Questions about how your photos are stored? Ask your PIXORA administrator.</p></div></div></div>;
}

function UploadDialog({ close, complete, notify, publicMode = false }: { close: () => void; complete: (count: number) => Promise<void>; notify: (message: string, kind?: Notice["kind"]) => void; publicMode?: boolean }) {
  const [files, setFiles] = useState<File[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  useEffect(() => () => xhrRef.current?.abort(), []);
  const allowed = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
  const addFiles = (incoming: FileList | File[]) => {
    setError("");
    const supported = Array.from(incoming).filter((file) => allowed.has(file.type) && file.size <= 50 * 1024 * 1024);
    if (supported.length !== incoming.length) setError("Some files were skipped. Use JPG, PNG, WEBP, or HEIC files up to 50 MB each.");
    setFiles((existing) => [...existing, ...supported].slice(0, 30));
  };
  const onDrop = (event: DragEvent) => { event.preventDefault(); setDragging(false); addFiles(event.dataTransfer.files); };
  const uploadFiles = async () => {
    if (!files.length) return;
    setError(""); setProgress(0);
    const data = new FormData();
    files.forEach((file) => data.append("photos", file));
    if (files.length === 1 && title.trim()) data.append("title", title.trim());
    if (files.length === 1 && description.trim()) data.append("description", description.trim());
    if (tags.trim()) data.append("tags", tags);
    const xhr = new XMLHttpRequest(); xhrRef.current = xhr;
    xhr.open("POST", apiUrl(publicMode ? "/api/public/photos" : "/api/photos")); xhr.withCredentials = !publicMode;
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) setProgress(Math.round(event.loaded / event.total * 100)); };
    xhr.onload = async () => {
      let result: { photos?: Photo[]; rejected?: string[]; error?: string };
      try { result = JSON.parse(xhr.responseText || "{}") as typeof result; }
      catch { setError("The server returned an invalid response. Please refresh and check your library."); setProgress(null); return; }
      if (xhr.status < 200 || xhr.status >= 300) { setError(result.error ?? "Upload failed. Please try again."); setProgress(null); return; }
      if (!result.photos?.length) { setError(`No photos were accepted${result.rejected?.length ? `: ${result.rejected.join(", ")}` : "."}`); setProgress(null); return; }
      if (result.rejected?.length) notify(`${result.rejected.length} file(s) could not be verified and weren't saved.`, "error");
      try { await complete(result.photos.length); close(); }
      catch (reason) { setError(displayError(reason)); setProgress(null); }
    };
    xhr.onerror = () => { setError("Your upload couldn't reach the server. Check your connection and try again."); setProgress(null); };
    xhr.onabort = () => setProgress(null);
    xhr.send(data);
  };
  const cancel = () => { xhrRef.current?.abort(); setProgress(null); };
  return <motion.div className="modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close}><motion.section className="upload-modal modal-card" initial={{ opacity: 0, y: 14, scale: .98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8, scale: .98 }} onClick={(event) => event.stopPropagation()}>
    <div className="modal-heading"><div><p className="eyebrow">A NEW CHAPTER</p><h2>Add to your universe</h2><p>Every photo deserves a lovely home.</p></div><button className="icon-button" onClick={close} aria-label="Close"><X size={19} /></button></div>
    <div className={`drop-zone ${dragging ? "drag-active" : ""}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop} onClick={() => inputRef.current?.click()} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter") inputRef.current?.click(); }}>
      <input ref={inputRef} type="file" accept=".jpg,.jpeg,.png,.webp,.heic,image/jpeg,image/png,image/webp,image/heic" multiple hidden onChange={(event) => { if (event.target.files) addFiles(event.target.files); event.target.value = ""; }} />
      <div className="drop-icon"><Upload size={21} /></div><strong>Drop your photos here</strong><span>or <b>browse your device</b></span><small>JPG · PNG · WEBP · HEIC &nbsp;·&nbsp; Up to 50 MB each</small>
    </div>
    {files.length > 0 && <div className="upload-file-list">{files.map((file, index) => <UploadFileRow key={`${file.name}-${index}`} file={file} remove={() => setFiles((list) => list.filter((_, itemIndex) => itemIndex !== index))} />)}</div>}
    {files.length === 1 && <div className="upload-meta"><label>Title <span>optional</span><input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="A name for this moment" maxLength={160} /></label><label>Description <span>optional</span><input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="A few words to remember" maxLength={2000} /></label><label>Tags <span>comma separated</span><input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="summer, family, travel" /></label></div>}
    {files.length > 1 && <div className="upload-tag-field"><label>Tags for all photos <span>optional · comma separated</span><input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="summer, family, travel" /></label></div>}
    {error && <div className="form-error">{error}</div>}
    {progress !== null && <div className="upload-progress"><div><span>{progress === 100 ? "Saving your photos..." : `Uploading ${files.length} ${files.length === 1 ? "photo" : "photos"}`}</span><b>{progress}%</b></div><div className="storage-large-meter"><span style={{ width: `${progress}%` }} /></div></div>}
    <div className="upload-footer"><span>{files.length ? `${files.length} selected · ${formatBytes(files.reduce((sum, file) => sum + file.size, 0))}` : publicMode ? "Public to everyone · Anyone can save a copy" : "Stored securely on this server"}</span>{progress !== null ? <button className="button button-subtle" onClick={cancel}>Cancel upload</button> : <button className="button button-primary" disabled={!files.length} onClick={uploadFiles}><Upload size={16} /> Upload {files.length ? ` ${files.length}` : ""} {files.length === 1 ? "photo" : "photos"}</button>}</div>
  </motion.section></motion.div>;
}

function UploadFileRow({ file, remove }: { file: File; remove: () => void }) {
  const [previewUrl, setPreviewUrl] = useState("");
  useEffect(() => {
    if (!file.type.startsWith("image/") || file.type === "image/heic" || file.type === "image/heif") return;
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <div className="upload-file"><div className="file-thumb">{previewUrl ? <img src={previewUrl} alt="" /> : <FileImage size={16} />}</div><span><b>{file.name}</b><small>{formatBytes(file.size)}</small></span><button className="icon-button" onClick={remove} aria-label={`Remove ${file.name}`}><X size={15} /></button></div>;
}

function ShareDialog({ photo, close, create }: { photo: Photo; close: () => void; create: (photo: Photo, expiresInHours: number | undefined, allowDownload: boolean) => void }) {
  const [expiry, setExpiry] = useState("168");
  const [allowDownload, setAllowDownload] = useState(true);
  return <motion.div className="modal-backdrop share-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close}><motion.section className="share-modal modal-card" initial={{ opacity: 0, y: 12, scale: .98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8 }} onClick={(event) => event.stopPropagation()}>
    <div className="modal-heading"><div><p className="eyebrow">SHARE A MOMENT</p><h2>Make a share link</h2><p>This photo is already visible in the public gallery.</p></div><button className="icon-button" onClick={close}><X size={19} /></button></div>
    <div className="share-photo-preview"><img src={apiUrl(photo.imageUrl)} alt="" /><span><b>{photo.title}</b><small>Private until you share the link</small></span></div>
    <label className="share-expiry">Link expires<select value={expiry} onChange={(event) => setExpiry(event.target.value)}><option value="24">After 1 day</option><option value="168">After 7 days</option><option value="720">After 30 days</option><option value="never">Never</option></select></label>
    <label className="share-download"><span><b>Allow downloads</b><small>People with the link can save a copy.</small></span><input type="checkbox" checked={allowDownload} onChange={(event) => setAllowDownload(event.target.checked)} /></label>
    <div className="upload-footer"><span>Revoke anytime from Shared links.</span><button className="button button-primary" onClick={() => create(photo, expiry === "never" ? undefined : Number(expiry), allowDownload)}><Share2 size={15} /> Create link & copy</button></div>
  </motion.section></motion.div>;
}

function PhotoViewer({ photo, photos, close, onPhoto, favorite, remove, share, download, details, trash }: {
  photo: Photo; photos: Photo[]; close: () => void; onPhoto: (photo: Photo) => void; favorite: (photo: Photo) => void;
  remove: (photo: Photo) => void; share: () => void; download: (photo: Photo) => void; details: () => void; trash: boolean;
}) {
  const [zoom, setZoom] = useState(1);
  const index = photos.findIndex((item) => item.id === photo.id);
  const change = useCallback((delta: number) => {
    if (!photos.length || index < 0) return;
    onPhoto(photos[(index + delta + photos.length) % photos.length]);
    setZoom(1);
  }, [photos, index, onPhoto]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
      if (event.key === "ArrowRight") change(1);
      if (event.key === "ArrowLeft") change(-1);
      if (event.key === "+" || event.key === "=") setZoom((value) => Math.min(3, value + .25));
      if (event.key === "-") setZoom((value) => Math.max(.5, value - .25));
    };
    window.addEventListener("keydown", listener); return () => window.removeEventListener("keydown", listener);
  }, [change, close]);
  const fullscreen = () => document.fullscreenElement ? document.exitFullscreen() : document.querySelector(".viewer-modal")?.requestFullscreen();
  return <motion.div className="viewer-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close}><section className="viewer-modal" onClick={(event) => event.stopPropagation()}>
    <div className="viewer-topbar"><div className="viewer-photo-name"><span>{photo.title}</span><small>{index + 1} of {photos.length} · {formatDate(photo.uploadedAt)}</small></div><div className="viewer-tools"><button className="viewer-tool" onClick={() => setZoom((value) => Math.max(.5, value - .25))} title="Zoom out"><ZoomOut size={18} /></button><span className="zoom-label">{Math.round(zoom * 100)}%</span><button className="viewer-tool" onClick={() => setZoom((value) => Math.min(3, value + .25))} title="Zoom in"><ZoomIn size={18} /></button><span className="viewer-divider" />{!trash && <><button className={`viewer-tool ${photo.favorite ? "is-favorite" : ""}`} onClick={() => favorite(photo)} title="Favourite"><Heart size={19} fill={photo.favorite ? "currentColor" : "none"} /></button><button className="viewer-tool" onClick={share} title="Share"><Share2 size={18} /></button></>}<button className="viewer-tool" onClick={() => download(photo)} title="Download"><Download size={18} /></button><button className="viewer-tool" onClick={fullscreen} title="Fullscreen"><ExternalLink size={18} /></button>{!trash && <button className="viewer-tool" onClick={details} title="Photo details"><Ellipsis size={20} /></button>}<button className="viewer-tool viewer-close" onClick={close} title="Close"><X size={20} /></button></div></div>
    <div className="viewer-stage"><button className="viewer-arrow previous" onClick={() => change(-1)} aria-label="Previous photo"><ChevronLeft size={25} /></button><img src={apiUrl(photo.imageUrl)} alt={photo.title} style={{ transform: `scale(${zoom})` }} /><button className="viewer-arrow next" onClick={() => change(1)} aria-label="Next photo"><ChevronRight size={25} /></button></div>
    <div className="viewer-bottom"><span><strong>{photo.title}</strong>{photo.description && <span> · {photo.description}</span>}</span><span>{formatBytes(photo.size)} · {photo.mimeType.split("/")[1]?.toUpperCase()}</span><button className="viewer-delete" onClick={() => remove(photo)}><Trash2 size={15} /> {trash ? "Delete permanently" : "Move to trash"}</button></div>
  </section></motion.div>;
}

function PhotoDetails({ photo, albums, update, addToAlbum, close }: {
  photo: Photo; albums: Album[]; update: (updates: Partial<Photo>) => void;
  addToAlbum: (album: Album, photoId: string) => void; close: () => void;
}) {
  const [title, setTitle] = useState(photo.title);
  const [description, setDescription] = useState(photo.description);
  const [tags, setTags] = useState(photo.tags.join(", "));
  const [addAlbum, setAddAlbum] = useState("");
  useEffect(() => { setTitle(photo.title); setDescription(photo.description); setTags(photo.tags.join(", ")); }, [photo]);
  return <motion.div className="modal-backdrop details-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close}><motion.aside className="details-panel" initial={{ x: 25 }} animate={{ x: 0 }} exit={{ x: 25 }} onClick={(event) => event.stopPropagation()}>
    <div className="details-heading"><div><p className="eyebrow">PHOTO DETAILS</p><h2>About this moment</h2></div><button className="icon-button" onClick={close}><X size={19} /></button></div>
    <img className="details-preview" src={apiUrl(photo.imageUrl)} alt={photo.title} />
    <form className="details-form" onSubmit={(event) => { event.preventDefault(); update({ title, description, tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean) }); }}>
      <label>Title<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} /></label><label>Description<textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={3} maxLength={2000} placeholder="Add a little more to the story..." /></label><label>Tags<input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="Separate tags with commas" /></label>
      <button className="button button-primary button-small">Save details</button>
    </form>
    <div className="details-metadata"><h3>File information</h3><div><span>Uploaded</span><b>{formatDate(photo.uploadedAt)}</b></div><div><span>File name</span><b>{photo.originalName}</b></div><div><span>File size</span><b>{formatBytes(photo.size)}</b></div><div><span>Format</span><b>{photo.mimeType.split("/")[1]?.toUpperCase()}</b></div></div>
    {albums.length > 0 && <div className="details-album-add"><label>Add to an album<select value={addAlbum} onChange={(event) => setAddAlbum(event.target.value)}><option value="">Choose collection...</option>{albums.filter((album) => !album.photoIds.includes(photo.id)).map((album) => <option key={album.id} value={album.id}>{album.name}</option>)}</select></label><button className="button button-subtle button-small" disabled={!addAlbum} onClick={() => { const album = albums.find((item) => item.id === addAlbum); if (album) addToAlbum(album, photo.id); setAddAlbum(""); }}><Plus size={14} /> Add</button></div>}
  </motion.aside></motion.div>;
}
