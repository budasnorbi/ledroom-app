"""Pure-PyTorch stand-in for the four NATTEN (<=0.17) ops allin1 uses, so allin1 runs
on Windows where old NATTEN has no build. Neighborhood attention: each position
attends to `kernel_size` neighbours spaced by `dilation`, the window shifted (not
padded) at the edges; rpb is the relative position bias, (heads, 2k-1[, 2k-1])."""
import sys
import types

import torch


def _neighbours(length: int, k: int, d: int, device):
    """For each position: indices of its k neighbours and their rpb offsets (0..2k-2)."""
    i = torch.arange(length, device=device)
    group = i % d
    j = i // d  # index within its dilation group
    group_len = (length - group + d - 1) // d
    start = torch.clamp(j - k // 2, min=0)
    start = torch.minimum(start, torch.clamp(group_len - k, min=0))
    steps = torch.arange(k, device=device)
    nj = start[:, None] + steps[None, :]  # (L, k) within-group neighbour index
    idx = nj * d + group[:, None]
    rel = nj - j[:, None] + (k - 1)
    return idx, rel


def natten1dqkrpb(q, k, rpb, kernel_size, dilation):
    # q, k: (B, h, L, D) -> (B, h, L, k)
    L = q.shape[2]
    idx, rel = _neighbours(L, kernel_size, dilation, q.device)
    kn = k[:, :, idx]  # (B, h, L, k, D)
    attn = torch.einsum("bhld,bhlkd->bhlk", q, kn)
    if rpb is not None:
        attn = attn + rpb[:, rel][None]  # rpb[:, rel]: (h, L, k)
    return attn


def natten1dav(attn, v, kernel_size, dilation):
    L = v.shape[2]
    idx, _ = _neighbours(L, kernel_size, dilation, v.device)
    return torch.einsum("bhlk,bhlkd->bhld", attn, v[:, :, idx])


def natten2dqkrpb(q, k, rpb, kernel_size, dilation):
    # q, k: (B, h, H, W, D) -> (B, h, H, W, k*k)
    H, W = q.shape[2], q.shape[3]
    ih, rh = _neighbours(H, kernel_size, dilation, q.device)
    iw, rw = _neighbours(W, kernel_size, dilation, q.device)
    kn = k[:, :, ih][:, :, :, :, iw]  # (B, h, H, kh, W, kw, D)
    attn = torch.einsum("bhxyd,bhxayzd->bhxyaz", q, kn)  # (B, h, H, W, kh, kw)
    if rpb is not None:
        bias = rpb[:, rh][:, :, :, rw]  # (h, H, kh, W, kw)
        attn = attn + bias.permute(0, 1, 3, 2, 4)[None]
    B, h = attn.shape[:2]
    return attn.reshape(B, h, H, W, kernel_size * kernel_size)


def natten2dav(attn, v, kernel_size, dilation):
    H, W = v.shape[2], v.shape[3]
    ih, _ = _neighbours(H, kernel_size, dilation, v.device)
    iw, _ = _neighbours(W, kernel_size, dilation, v.device)
    B, h = attn.shape[:2]
    a = attn.reshape(B, h, H, W, kernel_size, kernel_size)
    vn = v[:, :, ih][:, :, :, :, iw]  # (B, h, H, kh, W, kw, D)
    return torch.einsum("bhxyaz,bhxayzd->bhxyd", a, vn)


def install():
    """Makes `from natten.functional import ...` find these."""
    functional = types.ModuleType("natten.functional")
    for f in (natten1dqkrpb, natten1dav, natten2dqkrpb, natten2dav):
        setattr(functional, f.__name__, f)
    pkg = types.ModuleType("natten")
    pkg.functional = functional
    sys.modules["natten"] = pkg
    sys.modules["natten.functional"] = functional


if __name__ == "__main__":
    # self-check against a brute-force neighbourhood (1D, dilation 2, edges included)
    torch.manual_seed(0)
    B, h, L, D, k, d = 1, 2, 11, 4, 3, 2
    q, kk, v = (torch.randn(B, h, L, D) for _ in range(3))
    rpb = torch.randn(h, 2 * k - 1)
    a = natten1dqkrpb(q, kk, rpb, k, d)
    for i in range(L):
        g, j = i % d, i // d
        members = list(range(g, L, d))
        s = min(max(j - k // 2, 0), max(len(members) - k, 0))
        for n in range(k):
            jj = s + n
            want = (q[0, :, i] * kk[0, :, members[jj]]).sum(-1) + rpb[:, jj - j + k - 1]
            assert torch.allclose(a[0, :, i, n], want, atol=1e-5)
    out = natten1dav(a.softmax(-1), v, k, d)
    assert out.shape == v.shape
    a2 = natten2dqkrpb(torch.randn(1, 2, 5, 6, 4), torch.randn(1, 2, 5, 6, 4),
                       torch.randn(2, 5, 5), 3, 1)
    assert a2.shape == (1, 2, 5, 6, 9)
    print("natten shim ok")
