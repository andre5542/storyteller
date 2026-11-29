--[[
KOReader user patch: resolve ".local" names with multicast DNS.

The Kindle's own resolver doesn't do mDNS, so a server address like
http://storyteller.local:8001 (in the Storyteller plugin) fails there. This patch looks such names up
itself, by asking the local network (the way Bonjour/Avahi do), right before
KOReader connects. Plain DNS names and IP addresses are left alone.

- On the phone's hotspot, Storyteller+'s relay answers for storyteller.local.
- At home, whatever answers for that name on your network does (for example
  an Avahi alias on the server).

Install: copy this file into koreader/patches/ and restart KOReader.
Without a cable, from KOReader's terminal (Tools > More tools > Terminal):
  mkdir -p /mnt/us/koreader/patches && cd /mnt/us/koreader/patches
  curl -fLO https://raw.githubusercontent.com/andre5542/storyteller/main/koreader/2-mdns-local.lua
Remove: delete it, or turn it off under Patch Management.
]]

local logger = require("logger")
local socket = require("socket")
local http = require("socket.http")

local MDNS_GROUP, MDNS_PORT = "224.0.0.251", 5353
local TIMEOUT = 1.5      -- seconds to wait for an answer
local RESEND_EVERY = 0.5 -- seconds between repeated queries
local MAX_CACHE = 30     -- seconds to remember an answer at most

local cache = {} -- name -> { ip = "1.2.3.4", expires = time }

-- The Kindle's firewall drops incoming UDP unless it's a reply from the
-- address a packet went to. Answers to an mDNS question come from the device
-- that answers, not from the multicast group the question went to, so they'd
-- be dropped. Let in UDP from the mDNS port (until the Kindle restarts).
local ok_device, Device = pcall(require, "device")
if ok_device and Device:isKindle() then
    local rule = "INPUT -i wlan0 -p udp --sport 5353 -j ACCEPT"
    os.execute("iptables -D " .. rule .. " 2>/dev/null; iptables -I " .. rule)
end

local function u16(s, i)
    return s:byte(i) * 256 + s:byte(i + 1)
end

local function build_query(id, name)
    local labels = {}
    for label in name:gmatch("[^.]+") do
        labels[#labels + 1] = string.char(#label) .. label
    end
    return string.char(math.floor(id / 256), id % 256, -- ID
            0, 0,             -- standard query
            0, 1,             -- one question
            0, 0, 0, 0, 0, 0) -- no other records
        .. table.concat(labels) .. "\0"
        .. "\0\1\0\1"         -- type A, class IN
end

-- Returns the index just past the (possibly compressed) name at i.
local function skip_name(msg, i)
    while true do
        local len = msg:byte(i)
        if not len then return nil end
        if len == 0 then return i + 1 end
        if len >= 0xC0 then return i + 2 end -- a pointer ends the name
        i = i + 1 + len
    end
end

-- Returns ip, ttl if msg is the answer to query id with an IPv4 address.
local function parse_answer(msg, id)
    if #msg < 12 or u16(msg, 1) ~= id or msg:byte(3) < 0x80 then return nil end
    local questions, answers = u16(msg, 5), u16(msg, 7)
    local i = 13
    for _ = 1, questions do
        i = skip_name(msg, i)
        if not i then return nil end
        i = i + 4
    end
    for _ = 1, answers do
        i = skip_name(msg, i)
        if not i or i + 9 > #msg then return nil end
        local rtype, rdlength = u16(msg, i), u16(msg, i + 8)
        local ttl = u16(msg, i + 4) * 65536 + u16(msg, i + 6)
        local rdata = i + 10
        if rtype == 1 and rdlength == 4 and rdata + 3 <= #msg then
            return string.format("%d.%d.%d.%d", msg:byte(rdata, rdata + 3)), ttl
        end
        i = rdata + rdlength
    end
end

-- Asks the local network for name's IPv4 address. Returns nil if nobody
-- answers within TIMEOUT.
local function resolve(name)
    name = name:lower():gsub("%.$", "")
    local hit = cache[name]
    if hit and hit.expires > socket.gettime() then return hit.ip end

    local udp = socket.udp()
    if not udp then return nil end
    udp:settimeout(0.1)
    pcall(udp.setoption, udp, "ip-multicast-ttl", 255)

    local id = math.floor(socket.gettime() * 1000) % 65535 + 1
    local query = build_query(id, name)
    local deadline = socket.gettime() + TIMEOUT
    local next_send = 0
    local ip, ttl
    while not ip and socket.gettime() < deadline do
        if socket.gettime() >= next_send then
            udp:sendto(query, MDNS_GROUP, MDNS_PORT)
            next_send = socket.gettime() + RESEND_EVERY
        end
        local msg = udp:receive()
        if msg then ip, ttl = parse_answer(msg, id) end
    end
    udp:close()

    if ip then
        cache[name] = { ip = ip, expires = socket.gettime() + math.min(ttl or 0, MAX_CACHE) }
    end
    return ip
end

-- Every HTTP(S) request in KOReader, including Progress sync, connects
-- through http.open. The Host header was already built from the original
-- name, so the server still sees "storyteller.local".
local orig_open = http.open
http.open = function(host, port, create)
    if type(host) == "string" and host:lower():match("%.local%.?$") then
        local ip = resolve(host)
        if ip then
            logger.info("mdns-local:", host, "is", ip)
            host = ip
        else
            logger.warn("mdns-local: nobody answered for", host)
        end
    end
    return orig_open(host, port, create)
end
