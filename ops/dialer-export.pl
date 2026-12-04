#!/usr/bin/perl
#
# dialer-export.pl - READ-ONLY snapshot of the VICIdial settings the Voice Agent Console cannot get over HTTP.
# Run it ON THE DIALER (5.9.21.61):    perl dialer-export.pl > dialer-snapshot.json
# Then copy dialer-snapshot.json into the console's data folder (file name: dialer-snapshot.json).
#
# It only runs SELECT statements. It reads the DB login from /etc/astguiclient.conf (the normal VICIdial file).
# Password / secret columns are not exported. Nothing is written to the dialer.
use strict;
use warnings;
use DBI;
use POSIX qw(strftime);

my $conf = $ENV{ASTGUICLIENT_CONF} || '/etc/astguiclient.conf';
my %c;
open(my $fh, '<', $conf) or die "Cannot read $conf: $!\n";
while (my $l = <$fh>) {
    next if $l =~ /^\s*#/;
    $c{$1} = $2 if $l =~ /^\s*(\w+)\s*=>?\s*(\S+)/;
}
close $fh;
for my $k (qw(VARDB_server VARDB_database VARDB_user VARDB_pass)) { die "Missing $k in $conf\n" unless defined $c{$k}; }
my $port = $c{VARDB_port} || 3306;

my $dbh = DBI->connect("DBI:mysql:$c{VARDB_database}:$c{VARDB_server}:$port", $c{VARDB_user}, $c{VARDB_pass}, { RaiseError => 0, PrintError => 0 })
    or die "Cannot connect to the dialer database: $DBI::errstr\n";

# table => optional WHERE (all SELECT only). Columns whose name looks like a secret are dropped.
my @tables = (
    ['vicidial_statuses',          ''],
    ['vicidial_campaign_statuses', ''],
    ['vicidial_inbound_groups',    ''],
    ['vicidial_campaigns',         ''],
    ['vicidial_remote_agents',     ''],
    ['vicidial_server_carriers',   ''],
    ['vicidial_user_groups',       ''],
    ['servers',                    ''],
    ['vicidial_pause_codes',       ''],
    ['vicidial_lists',             ''],
    ['phones',                     ''],
);
my $secret = qr/pass|secret|pwd|api_key|token|md5/i;

sub jstr {
    my ($s) = @_;
    return 'null' unless defined $s;
    $s =~ s/\\/\\\\/g; $s =~ s/"/\\"/g; $s =~ s/\r/\\r/g; $s =~ s/\n/\\n/g; $s =~ s/\t/\\t/g;
    $s =~ s/([\x00-\x1f])/sprintf('\\u%04x', ord($1))/ge;
    return '"' . $s . '"';
}

my (@tjson, @ejson);
for my $t (@tables) {
    my ($name, $extra) = @$t;
    my $sth = $dbh->prepare("SELECT * FROM $name $extra");
    if (!$sth || !$sth->execute) { push @ejson, jstr($name) . ':' . jstr($dbh->errstr || 'query failed'); next; }
    my @cols = @{ $sth->{NAME_lc} };
    my @keep = grep { $cols[$_] !~ $secret } 0 .. $#cols;
    my @rows;
    while (my $r = $sth->fetchrow_arrayref) {
        push @rows, '{' . join(',', map { jstr($cols[$_]) . ':' . jstr($r->[$_]) } @keep) . '}';
    }
    push @tjson, jstr($name) . ':[' . join(',', @rows) . ']';
}
$dbh->disconnect;

chomp(my $host = `hostname`);
print '{"generatedAt":' . jstr(strftime('%Y-%m-%dT%H:%M:%SZ', gmtime)) . ',"host":' . jstr($host)
    . ',"tables":{' . join(',', @tjson) . '},"errors":{' . join(',', @ejson) . "}}\n";
