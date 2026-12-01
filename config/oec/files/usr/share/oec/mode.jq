# Shared conversion for the saved LuCI form and the submitted addresses.
def ipnum:
  if type != "string" then null else
    split(".")
    | if length == 4 and all(.[];
        length >= 1 and length <= 3 and (length == 1 or (startswith("0") | not))
        and all(explode[]; . >= 48 and . <= 57))
      then map(tonumber)
        | if all(.[]; . <= 255) then reduce .[] as $v (0; . * 256 + $v) else null end
      else null end
  end;
def dotted:
  . as $ip | [16777216, 65536, 256, 1] | map(($ip / . | floor) % 256 | tostring) | join(".");
def unicast: . != null and . >= 16777216 and . < 3758096384 and ((. / 16777216 | floor) != 127);
def blocksize($mask):
  (4294967296 - (($mask | ipnum) // 4294967296)) as $s
  | first(range(2;32) | pow(2;.) | select(. == $s)) // 0;
def hostin($base;$size): unicast and . > $base and . < ($base + $size - 1);

if $action == "read" then
  .router |= (
    (.ip | split("/")) as $addr
    | .ip = $addr[0]
    | .mask = (if $addr[1] then (4294967296 - pow(2;32-($addr[1]|tonumber)) | dotted)
               else (.mask | select(length>0)) // "255.255.255.0" end)
    | blocksize(.mask) as $s
    | if $s > 0 and (.ip|ipnum) != null then
        ((.ip | ipnum) / $s | floor) * $s + (.start | tonumber) as $first
        | .end = ($first + (.limit|tonumber) - 1 | dotted) | .start = ($first|dotted)
      else .start = "" | .end = "" end | del(.limit))
elif .mode == "dhcp" then {mode}
elif .mode == "router" or .mode == "static" then
  (.ip|ipnum) as $ip | blocksize(.mask) as $size
  | if ($ip|unicast|not) then error("请填写有效的 IPv4 管理地址。")
    elif $size == 0 then error("请填写连续的子网掩码，前缀长度须为 1 至 30。")
    else . end
  | (($ip / $size | floor) * $size) as $base
  | if ($ip | hostin($base;$size) | not) then error("管理地址不能使用网络地址或广播地址。") else . end
  | if .mode == "router" then
      (.start|ipnum) as $lo | (.end|ipnum) as $hi
      | if (($lo|hostin($base;$size)) and ($hi|hostin($base;$size)) and $lo <= $hi) | not
        then error("DHCP 起止地址须在管理网段内，且起始地址不能大于结束地址。")
        elif $lo <= $ip and $ip <= $hi then error("DHCP 地址池不能包含 OEC 的管理地址。")
        else {mode,ip,mask,start:($lo-$base),limit:($hi-$lo+1)} end
    else
      (.gateway|ipnum) as $gw
      | if ($gw|hostin($base;$size)|not) or $gw==$ip then error("上游网关须与管理地址同网段，并使用不同的主机地址。") else . end
      | (.dns // "" | split("，") | join(" ") | split(",") | join(" ")
         | split(" ") | map(select(length>0))) as $dns
      | if all($dns[]; ipnum|unicast) then {mode,ip,mask,gateway,dns:($dns|join(" "))}
        else error("DNS 服务器须填写 IPv4 地址，多个地址用空格分开。") end
    end
else error("请选择工作模式。") end
