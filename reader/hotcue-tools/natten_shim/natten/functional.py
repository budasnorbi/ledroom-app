"""Pure-PyTorch stand-in for the four NATTEN (0.14-0.17 API) ops used by allin1.

NATTEN has no Windows wheels. These match its semantics: for every query
position, attend to `kernel_size` neighbours within the same dilation group,
with the window clamped at the sequence edges, plus a relative position bias
(rpb) indexed the same way NATTEN does.
"""
import torch


def _neighbourhood(length, kernel_size, dilation, device):
    """Return (key_index[L, K], rpb_index[L, K]) for one axis."""
    nh = kernel_size // 2
    pos = torch.arange(length, device=device)
    r = pos % dilation
    j = pos // dilation
    group_len = (length - r + dilation - 1) // dilation
    if int(group_len.min()) < kernel_size:
        raise ValueError(f"sequence too short for kernel {kernel_size} with dilation {dilation}")
    start = torch.clamp(j - nh, min=0)
    start = torch.minimum(start, group_len - kernel_size)
    pb = nh + torch.clamp(nh - j, min=0) + torch.clamp(group_len - j - 1 - nh, max=0)
    k = torch.arange(kernel_size, device=device)
    key_index = r[:, None] + (start[:, None] + k[None, :]) * dilation
    rpb_index = pb[:, None] + k[None, :]
    return key_index, rpb_index


def natten1dqkrpb(query, key, rpb, kernel_size, dilation):
    # query, key: (B, H, L, D); rpb: (H, 2K-1) -> attn (B, H, L, K)
    L = query.shape[2]
    idx, pb = _neighbourhood(L, kernel_size, dilation, query.device)
    keys = key[:, :, idx]  # (B, H, L, K, D)
    attn = torch.einsum("bhld,bhlkd->bhlk", query, keys)
    if rpb is not None:
        attn = attn + rpb[:, pb].unsqueeze(0)  # (1, H, L, K)
    return attn


def natten1dav(attn, value, kernel_size, dilation):
    # attn: (B, H, L, K); value: (B, H, L, D) -> (B, H, L, D)
    L = value.shape[2]
    idx, _ = _neighbourhood(L, kernel_size, dilation, value.device)
    vals = value[:, :, idx]  # (B, H, L, K, D)
    return torch.einsum("bhlk,bhlkd->bhld", attn, vals)


def _gather2d(x, ix, iy):
    # x: (B, H, X, Y, D) -> (B, H, X, Y, Kx*Ky, D)
    g = x[:, :, ix]  # (B, H, X, Kx, Y, D)
    g = g[:, :, :, :, iy]  # (B, H, X, Kx, Y, Ky, D)
    g = g.permute(0, 1, 2, 4, 3, 5, 6)  # (B, H, X, Y, Kx, Ky, D)
    B, H, X, Y, Kx, Ky, D = g.shape
    return g.reshape(B, H, X, Y, Kx * Ky, D)


def natten2dqkrpb(query, key, rpb, kernel_size, dilation):
    # query, key: (B, H, X, Y, D); rpb: (H, 2K-1, 2K-1) -> attn (B, H, X, Y, K*K)
    X, Y = query.shape[2], query.shape[3]
    ix, px = _neighbourhood(X, kernel_size, dilation, query.device)
    iy, py = _neighbourhood(Y, kernel_size, dilation, query.device)
    keys = _gather2d(key, ix, iy)
    attn = torch.einsum("bhxyd,bhxykd->bhxyk", query, keys)
    if rpb is not None:
        bias = rpb[:, px[:, None, :, None], py[None, :, None, :]]  # (H, X, Y, Kx, Ky)
        attn = attn + bias.reshape(rpb.shape[0], X, Y, -1).unsqueeze(0)
    return attn


def natten2dav(attn, value, kernel_size, dilation):
    # attn: (B, H, X, Y, K*K); value: (B, H, X, Y, D) -> (B, H, X, Y, D)
    X, Y = value.shape[2], value.shape[3]
    ix, _ = _neighbourhood(X, kernel_size, dilation, value.device)
    iy, _ = _neighbourhood(Y, kernel_size, dilation, value.device)
    vals = _gather2d(value, ix, iy)
    return torch.einsum("bhxyk,bhxykd->bhxyd", attn, vals)
